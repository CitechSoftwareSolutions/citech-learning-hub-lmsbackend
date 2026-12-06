const prisma = require("../config/db");
const dailyService = require("./daily.service");
const eventPassService = require("./eventPass.service");
const paymentAccessService = require("./paymentAccess.service");
const { AppError, BadRequestError, NotFoundError, ForbiddenError } = require("../utils/errors");

/**
 * The built-in live classroom.
 *
 * Course classes: every session of every batch is held in its own private Daily room. Admins and the batch's lecturers host; the batch's enrolled students join.
 *
 * Workshops with `liveRoomEnabled`: admins and the assigned lecturer host. Students with a
 * confirmed seat (paid, or free) join from the LMS; website guests through their personal
 * session link.
 *
 * Nobody gets a room address without a meeting token from here, and tokens only exist
 * inside the class window.
 */

const HOST_OPENS_BEFORE_MS = 60 * 60 * 1000;
const PARTICIPANT_OPENS_BEFORE_MS = eventPassService.OPENS_BEFORE_MS; // 30 minutes
const GRACE_AFTER_END_MS = eventPassService.GRACE_AFTER_END_MS; // 30 minutes
const LIST_LOOKBACK_MS = 12 * 60 * 60 * 1000;
const LIST_LOOKAHEAD_MS = 30 * 24 * 60 * 60 * 1000;
const ACTIVE_ENROLLMENT = { accessStatus: "OPEN", status: { in: ["ACTIVE", "COMPLETED"] } };
const KINDS = ["course-session", "workshop"];
/** Start can be pressed from 15 minutes before the scheduled start */
const START_EARLY_MS = 15 * 60 * 1000;

// ── Windows ────────────────────────────────────────────────────────────────

function windowFor(startsAt, endsAt) {
  const start = new Date(startsAt);
  const end = endsAt ? new Date(endsAt) : new Date(start.getTime() + eventPassService.DEFAULT_DURATION_MS);
  return {
    startsAt: start,
    endsAt: end,
    hostOpensAt: new Date(start.getTime() - HOST_OPENS_BEFORE_MS),
    participantOpensAt: new Date(start.getTime() - PARTICIPANT_OPENS_BEFORE_MS),
    expiresAt: new Date(end.getTime() + GRACE_AFTER_END_MS),
  };
}

function stateOf(window, isHost, now = new Date()) {
  const opensAt = isHost ? window.hostOpensAt : window.participantOpensAt;
  if (now > window.expiresAt) return "ENDED";
  if (now >= opensAt) return "OPEN";
  return "UPCOMING";
}


// ── Who may host ───────────────────────────────────────────────────────────

async function instructorIdFor(user) {
  if (user.role !== "INSTRUCTOR") return null;
  const instructor = await prisma.instructor.findUnique({ where: { userId: user.userId }, select: { instructorId: true } });
  return instructor?.instructorId ?? null;
}

async function lecturesBatch(instructorId, batch) {
  if (!instructorId) return false;
  const count = await prisma.lecturerAssignment.count({
    where: {
      instructorId,
      OR: [{ batchId: batch.batchId }, { batchId: null, courseId: batch.courseId }],
    },
  });
  return count > 0;
}

// ── Loading ────────────────────────────────────────────────────────────────

async function loadCourseSession(sessionId) {
  const session = await prisma.courseSession.findUnique({
    where: { sessionId },
    include: { batch: { include: { course: { select: { courseId: true, courseName: true } } } } },
  });
  if (!session) {
    throw new NotFoundError("Class not found");
  }
  return session;
}

async function loadWorkshop(workshopId) {
  const workshop = await prisma.workshop.findUnique({
    where: { workshopId },
    include: { host: { include: { user: { select: { fullName: true } } } } },
  });
  if (!workshop || !workshop.liveRoomEnabled) {
    throw new NotFoundError("This workshop is not held in the live classroom");
  }
  return workshop;
}

function parseTarget(kind, id) {
  if (!KINDS.includes(kind)) throw new NotFoundError("Unknown kind of live class");
  const num = Number(id);
  if (!Number.isInteger(num) || num <= 0) throw new BadRequestError("Invalid id");
  return num;
}

// ── Describing a class ─────────────────────────────────────────────────────

/** A course class is on Zoom when it has a Zoom link; otherwise it is held in the LMS classroom */
const isZoomClass = (session) => Boolean(session.liveUrl);
const inProgress = (session) => Boolean(session.actualStartAt && !session.actualEndAt);

function describeCourseSession(session, { isHost, now = new Date() }) {
  const window = windowFor(session.scheduledStartAt, session.scheduledEndAt);
  let state = session.status === "CANCELLED" ? "CANCELLED" : stateOf(window, isHost, now);
  // A class the lecturer started stays open for its hosts until they end it
  if (isHost && state === "ENDED" && inProgress(session)) state = "OPEN";
  return {
    kind: "course-session",
    id: session.sessionId,
    title: session.title || `Session ${session.sessionNumber}`,
    subtitle: `${session.batch.course.courseName} · ${session.batch.batchName}`,
    startsAt: window.startsAt,
    endsAt: window.endsAt,
    opensAt: isHost ? window.hostOpensAt : window.participantOpensAt,
    state,
    isHost,
    mode: isZoomClass(session) ? "zoom" : "room",
    /** Only hosts are given the Zoom link; students get it in their WhatsApp group */
    zoomUrl: isHost && isZoomClass(session) ? session.liveUrl : null,
    actualStartAt: session.actualStartAt ?? null,
    actualEndAt: session.actualEndAt ?? null,
    /** From when the lecturer can press Start (the class time is tracked for pay) */
    startOpensAt: new Date(window.startsAt.getTime() - START_EARLY_MS),
  };
}

function describeWorkshop(workshop, { isHost, now = new Date() }) {
  const window = windowFor(workshop.startsAt, workshop.endsAt);
  return {
    kind: "workshop",
    id: workshop.workshopId,
    title: workshop.title,
    subtitle: Number(workshop.price) === 0 ? "Free workshop" : "Workshop",
    startsAt: window.startsAt,
    endsAt: window.endsAt,
    opensAt: isHost ? window.hostOpensAt : window.participantOpensAt,
    state: stateOf(window, isHost, now),
    isHost,
    mode: "room",
    hostName: workshop.host?.user?.fullName ?? null,
  };
}

// ── Listing ────────────────────────────────────────────────────────────────

/** Live classes the signed-in person can host or attend, from 12 hours ago to 30 days ahead */
async function listForUser(user, now = new Date()) {
  const from = new Date(now.getTime() - LIST_LOOKBACK_MS);
  const to = new Date(now.getTime() + LIST_LOOKAHEAD_MS);
  const sessionInclude = { batch: { include: { course: { select: { courseId: true, courseName: true } } } } };
  const inWindow = { scheduledEndAt: { gte: from }, scheduledStartAt: { lte: to } };
  const sessionWhere = {
    status: { not: "CANCELLED" },
    // Hosts also see classes they started and have not ended, however long ago
    AND: [user.role === "STUDENT" ? inWindow : { OR: [inWindow, { actualStartAt: { not: null }, actualEndAt: null }] }],
  };
  const workshopWhere = { liveRoomEnabled: true, startsAt: { gte: new Date(from.getTime() - 6 * 3600 * 1000), lte: to } };
  const workshopInclude = { host: { include: { user: { select: { fullName: true } } } } };

  let sessions = [];
  let workshops = [];
  let isHost = false;

  if (user.role === "ADMIN") {
    isHost = true;
    [sessions, workshops] = await Promise.all([
      prisma.courseSession.findMany({ where: sessionWhere, include: sessionInclude, take: 200 }),
      prisma.workshop.findMany({ where: workshopWhere, include: workshopInclude, take: 100 }),
    ]);
  } else if (user.role === "INSTRUCTOR") {
    isHost = true;
    const instructorId = await instructorIdFor(user);
    if (!instructorId) return [];
    const assignments = await prisma.lecturerAssignment.findMany({
      where: { instructorId },
      select: { batchId: true, courseId: true },
    });
    const batchIds = assignments.filter((a) => a.batchId).map((a) => a.batchId);
    const courseIds = assignments.filter((a) => !a.batchId).map((a) => a.courseId);
    [sessions, workshops] = await Promise.all([
      batchIds.length || courseIds.length
        ? prisma.courseSession.findMany({
            where: {
              ...sessionWhere,
              AND: [
                ...sessionWhere.AND,
                { OR: [{ batchId: { in: batchIds } }, { batch: { courseId: { in: courseIds } } }] },
              ],
            },
            include: sessionInclude,
            take: 200,
          })
        : [],
      prisma.workshop.findMany({ where: { ...workshopWhere, hostInstructorId: instructorId }, include: workshopInclude }),
    ]);
  } else if (user.role === "STUDENT" && user.studentId) {
    const enrollments = await prisma.enrollment.findMany({
      where: { ...ACTIVE_ENROLLMENT, studentId: user.studentId },
      select: { batchId: true },
    });
    const batchIds = enrollments.map((e) => e.batchId);
    [sessions, workshops] = await Promise.all([
      batchIds.length
        ? prisma.courseSession.findMany({ where: { ...sessionWhere, batchId: { in: batchIds } }, include: sessionInclude })
        : [],
      prisma.workshop.findMany({
        where: {
          ...workshopWhere,
          status: { not: "DRAFT" },
          bookings: { some: { studentId: user.studentId, status: "PAID" } },
        },
        include: workshopInclude,
      }),
    ]);
  }

  const items = [
    ...sessions.map((s) => describeCourseSession(s, { isHost, now })),
    ...workshops.map((w) => describeWorkshop(w, { isHost, now })),
  ];
  return items.sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
}

// ── Joining ────────────────────────────────────────────────────────────────

function assertOpen(described) {
  if (described.state === "CANCELLED") throw new AppError("This class was cancelled", 409);
  if (described.state === "ENDED") throw new AppError("This class has ended", 410);
  if (described.state === "UPCOMING") {
    const err = new AppError("This class is not open yet", 409);
    err.opensAt = described.opensAt;
    throw err;
  }
}

function assertNotZoom(session, isHost) {
  if (!isZoomClass(session)) return;
  throw new AppError(
    isHost
      ? "This class is held on Zoom. Press Start class to open the Zoom meeting."
      : "This class is held on Zoom. Use the Zoom link shared in your batch WhatsApp group.",
    409
  );
}

// ── Start and end (tracked for the lecturer's pay) ─────────────────────────

async function loadHostedSession(user, rawId) {
  const id = parseTarget("course-session", rawId);
  const session = await loadCourseSession(id);
  if (user.role !== "ADMIN") {
    if (user.role !== "INSTRUCTOR" || !(await lecturesBatch(await instructorIdFor(user), session.batch))) {
      throw new ForbiddenError("Only a lecturer of this batch can start or end its classes");
    }
  }
  if (session.status === "CANCELLED") throw new AppError("This class was cancelled", 409);
  return session;
}

function timesOf(session) {
  return {
    sessionId: session.sessionId,
    mode: isZoomClass(session) ? "zoom" : "room",
    zoomUrl: session.liveUrl || null,
    actualStartAt: session.actualStartAt,
    actualEndAt: session.actualEndAt,
  };
}

/**
 * The lecturer presses Start: the time is recorded (once) and they are given the Zoom link,
 * or go on to the LMS classroom. Allowed from 15 minutes before the start until 30 minutes
 * after the scheduled end.
 */
async function startClass(user, rawId, now = new Date()) {
  const session = await loadHostedSession(user, rawId);
  if (session.actualStartAt) return timesOf(session);
  const window = windowFor(session.scheduledStartAt, session.scheduledEndAt);
  const opensAt = new Date(window.startsAt.getTime() - START_EARLY_MS);
  if (now < opensAt) {
    const err = new AppError(
      `You can start this class from ${opensAt.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: session.timezone || "UTC" })}`,
      409
    );
    err.opensAt = opensAt;
    throw err;
  }
  if (now > window.expiresAt) {
    throw new AppError("This class's time has passed. Ask the coordinator to record its start and end times.", 410);
  }
  // Only the first press counts, even if two people press at once
  await prisma.courseSession.updateMany({
    where: { sessionId: session.sessionId, actualStartAt: null },
    data: { actualStartAt: now, startedByUserId: user.userId },
  });
  return timesOf(await loadCourseSession(session.sessionId));
}

/** The lecturer presses End: the time is recorded (once) */
async function endClass(user, rawId, now = new Date()) {
  const session = await loadHostedSession(user, rawId);
  if (!session.actualStartAt) throw new AppError("This class has not been started", 409);
  if (!session.actualEndAt) {
    await prisma.courseSession.updateMany({
      where: { sessionId: session.sessionId, actualEndAt: null },
      data: { actualEndAt: now, endedByUserId: user.userId, status: session.status === "RESCHEDULED" ? "RESCHEDULED" : "COMPLETED" },
    });
  }
  return timesOf(await loadCourseSession(session.sessionId));
}

async function issueRoomAccess({ kind, id, window, userName, userKey, isHost, log }) {
  const name = dailyService.roomName(kind === "workshop" ? "workshop" : "course-session", id);
  const roomUrl = await dailyService.ensureRoom(name, { opensAt: window.hostOpensAt, expiresAt: window.expiresAt });
  const token = await dailyService.createMeetingToken({
    roomName: name,
    userName,
    userId: userKey,
    isHost,
    expiresAt: window.expiresAt,
  });
  // Who joined is a record for the admin; never fail the join over it
  prisma.liveRoomJoin
    .create({ data: { roomName: name, eventKind: kind === "workshop" ? "WORKSHOP" : "COURSE_SESSION", displayName: userName, isHost, ...log } })
    .catch((err) => console.error("[live] could not record the join:", err.message));
  return { roomUrl, token };
}

/** Let a signed-in LMS user into a class */
async function joinAsUser(user, kind, rawId, now = new Date()) {
  const id = parseTarget(kind, rawId);

  if (kind === "course-session") {
    const session = await loadCourseSession(id);
    let isHost = false;
    if (user.role === "ADMIN") isHost = true;
    else if (user.role === "INSTRUCTOR") {
      isHost = await lecturesBatch(await instructorIdFor(user), session.batch);
      if (!isHost) throw new ForbiddenError("You are not a lecturer of this batch");
    } else if (user.role === "STUDENT" && user.studentId) {
      const enrollment = await prisma.enrollment.findFirst({
        where: { ...ACTIVE_ENROLLMENT, studentId: user.studentId, batchId: session.batchId },
        select: { enrollmentId: true },
      });
      if (!enrollment) throw new ForbiddenError("You are not enrolled in this batch");
      const accessEval = await paymentAccessService.evaluateStudentAccess(user.studentId);
      const access = paymentAccessService.checkMaterialAccess(
        { batchId: session.batchId, courseId: session.batch.courseId, uploadedAt: session.scheduledStartAt },
        accessEval
      );
      if (!access.isAccessible) {
        throw new ForbiddenError("This class is locked because an installment payment is pending. Please settle it to join.");
      }
    } else {
      throw new ForbiddenError("You cannot join this class");
    }

    const described = describeCourseSession(session, { isHost, now });
    assertNotZoom(session, isHost);
    assertOpen(described);
    const window = windowFor(session.scheduledStartAt, session.scheduledEndAt);
    const access = await issueRoomAccess({
      kind,
      id,
      window,
      userName: await displayName(user),
      userKey: `u${user.userId}`,
      isHost,
      log: { courseSessionId: id, userId: user.userId },
    });
    return { ...described, ...access };
  }

  const workshop = await loadWorkshop(id);
  let isHost = false;
  if (user.role === "ADMIN") isHost = true;
  else if (user.role === "INSTRUCTOR") {
    const instructorId = await instructorIdFor(user);
    isHost = Boolean(instructorId) && workshop.hostInstructorId === instructorId;
    if (!isHost) throw new ForbiddenError("You are not the host of this workshop");
  } else if (user.role === "STUDENT" && user.studentId) {
    if (workshop.status === "DRAFT") throw new NotFoundError("This workshop is not available");
    const booking = await prisma.workshopBooking.findFirst({
      where: { workshopId: id, studentId: user.studentId, status: "PAID" },
      select: { bookingId: true },
    });
    if (!booking) throw new ForbiddenError("You do not have a seat in this workshop");
  } else {
    throw new ForbiddenError("You cannot join this workshop");
  }

  const described = describeWorkshop(workshop, { isHost, now });
  assertOpen(described);
  const window = windowFor(workshop.startsAt, workshop.endsAt);
  const access = await issueRoomAccess({
    kind,
    id,
    window,
    userName: await displayName(user),
    userKey: `u${user.userId}`,
    isHost,
    log: { workshopId: id, userId: user.userId },
  });
  return { ...described, ...access };
}

/** Let a website guest into a paid workshop through their personal session link */
async function joinWithPass(token, now = new Date()) {
  const loaded = await eventPassService.loadPass(token, prisma, now);
  if (!loaded || loaded.kind !== "workshop" || !loaded.event.liveRoomEnabled) {
    throw new NotFoundError("This link is not valid");
  }
  const { booking, event: workshop } = loaded;
  if (booking.passRevokedAt) throw new ForbiddenError("This link has been switched off. Please contact us.");

  const described = describeWorkshop(workshop, { isHost: false, now });
  assertOpen(described);
  eventPassService.recordVisit(loaded, prisma, now);
  const window = windowFor(workshop.startsAt, workshop.endsAt);
  const userName = [booking.firstName, booking.lastName].filter(Boolean).join(" ");
  const access = await issueRoomAccess({
    kind: "workshop",
    id: workshop.workshopId,
    window,
    userName,
    userKey: `b${booking.bookingId}`,
    isHost: false,
    log: { workshopId: workshop.workshopId, bookingId: booking.bookingId },
  });
  return { ...described, ...access };
}

/**
 * Free course sessions are public: anyone on the free-courses page can join with a name,
 * no login. They enter as participants (never hosts), only inside the class window.
 */
async function joinFreeCourseSession(courseIdParam, sessionIdParam, body = {}, now = new Date()) {
  const courseId = Number(courseIdParam);
  const sessionId = Number(sessionIdParam);
  if (!Number.isInteger(courseId) || courseId <= 0 || !Number.isInteger(sessionId) || sessionId <= 0) {
    throw new NotFoundError("Class not found");
  }
  const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
  if (name.length < 2 || name.length > 60) throw new BadRequestError("Enter your name (2 to 60 characters)");

  const session = await prisma.courseSession.findUnique({
    where: { sessionId },
    include: { batch: { include: { course: { select: { courseId: true, courseName: true, isFree: true, status: true } } } } },
  });
  const course = session?.batch?.course;
  if (!session || !course || course.courseId !== courseId || !course.isFree || course.status !== "ACTIVE" || session.batch.status !== "ACTIVE") {
    throw new NotFoundError("Class not found");
  }

  const described = describeCourseSession(session, { isHost: false, now });
  assertNotZoom(session, false);
  assertOpen(described);
  const window = windowFor(session.scheduledStartAt, session.scheduledEndAt);
  const access = await issueRoomAccess({
    kind: "course-session",
    id: sessionId,
    window,
    userName: name,
    userKey: `g${require("crypto").randomBytes(8).toString("hex")}`,
    isHost: false,
    log: { courseSessionId: sessionId },
  });
  return { ...described, ...access };
}

async function displayName(user) {
  if (user.fullName) return user.fullName;
  const row = await prisma.user.findUnique({ where: { userId: user.userId }, select: { fullName: true } });
  return row?.fullName || "Participant";
}

/** Everyone who was let into a class, for its hosts */
async function listJoins(user, kind, rawId) {
  const id = parseTarget(kind, rawId);
  if (kind === "course-session") {
    const session = await loadCourseSession(id);
    if (user.role !== "ADMIN" && !(await lecturesBatch(await instructorIdFor(user), session.batch))) {
      throw new ForbiddenError("Only the class hosts can see who joined");
    }
  } else {
    const workshop = await loadWorkshop(id);
    if (user.role !== "ADMIN" && workshop.hostInstructorId !== (await instructorIdFor(user))) {
      throw new ForbiddenError("Only the class hosts can see who joined");
    }
  }
  const rows = await prisma.liveRoomJoin.findMany({
    where: kind === "course-session" ? { courseSessionId: id } : { workshopId: id },
    orderBy: { joinedAt: "asc" },
  });
  // One row per person: their first join and how many times they (re)joined
  const people = new Map();
  for (const row of rows) {
    const key = row.userId ? `u${row.userId}` : row.bookingId ? `b${row.bookingId}` : `n${row.displayName}`;
    const entry = people.get(key);
    if (entry) entry.joinCount += 1;
    else people.set(key, { displayName: row.displayName, isHost: row.isHost, firstJoinedAt: row.joinedAt, joinCount: 1 });
  }
  return [...people.values()];
}

module.exports = {
  isConfigured: dailyService.isConfigured,
  startClass,
  endClass,
  windowFor,
  stateOf,
  listForUser,
  joinAsUser,
  joinWithPass,
  joinFreeCourseSession,
  listJoins,
};
