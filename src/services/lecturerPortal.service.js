const bcrypt = require("bcryptjs");
const prisma = require("../config/db");
const liveClassroomService = require("./liveClassroom.service");
const { BadRequestError, NotFoundError, ForbiddenError } = require("../utils/errors");

/**
 * The lecturer portal: what a signed-in lecturer (role INSTRUCTOR) sees about their own
 * teaching. A lecturer teaches a batch when assigned to it directly, or to its whole course
 * (chosen on the course form). Nothing here reaches batches they do not teach.
 */

const BCRYPT_SALT_ROUNDS = Number(process.env.BCRYPT_SALT_ROUNDS) || 12;
const ACTIVE_ENROLLMENT = { accessStatus: "OPEN", status: { in: ["ACTIVE", "COMPLETED"] } };

async function lecturerFor(user) {
  if (!user || user.role !== "INSTRUCTOR") throw new ForbiddenError("A lecturer account is required");
  const instructor = await prisma.instructor.findUnique({
    where: { userId: user.userId },
    include: { user: { select: { fullName: true, email: true, phone: true } } },
  });
  if (!instructor) throw new ForbiddenError("This account is not set up as a lecturer");
  return instructor;
}

/** Ids of every batch the lecturer teaches */
async function taughtBatchIds(instructorId) {
  const assignments = await prisma.lecturerAssignment.findMany({
    where: { instructorId },
    select: { batchId: true, courseId: true },
  });
  const direct = assignments.filter((a) => a.batchId).map((a) => a.batchId);
  const courseIds = assignments.filter((a) => !a.batchId).map((a) => a.courseId);
  const viaCourse = courseIds.length
    ? (await prisma.batch.findMany({ where: { courseId: { in: courseIds } }, select: { batchId: true } })).map((b) => b.batchId)
    : [];
  return [...new Set([...direct, ...viaCourse])];
}

async function assertTeaches(instructorId, batchId) {
  const ids = await taughtBatchIds(instructorId);
  if (!ids.includes(batchId)) throw new NotFoundError("Batch not found");
}

function parseId(value, label) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestError(`Invalid ${label}`);
  return id;
}

/** The lecturer's batches with counts and the next class */
async function listBatches(user, now = new Date()) {
  const lecturer = await lecturerFor(user);
  const ids = await taughtBatchIds(lecturer.instructorId);
  if (ids.length === 0) return [];
  const batches = await prisma.batch.findMany({
    where: { batchId: { in: ids } },
    include: {
      course: { select: { courseId: true, courseName: true } },
      _count: { select: { enrollments: { where: ACTIVE_ENROLLMENT }, courseSessions: true } },
      courseSessions: {
        where: { scheduledEndAt: { gte: now }, status: { not: "CANCELLED" } },
        orderBy: { scheduledStartAt: "asc" },
        take: 1,
      },
    },
    orderBy: [{ status: "asc" }, { startDate: "desc" }],
  });
  return batches.map((b) => ({
    batchId: b.batchId,
    batchName: b.batchName,
    courseId: b.courseId,
    courseName: b.course?.courseName ?? null,
    status: b.status,
    startDate: b.startDate,
    endDate: b.endDate,
    studentCount: b._count.enrollments,
    sessionCount: b._count.courseSessions,
    nextSession: b.courseSessions[0]
      ? {
          sessionId: b.courseSessions[0].sessionId,
          title: b.courseSessions[0].title,
          scheduledStartAt: b.courseSessions[0].scheduledStartAt,
          scheduledEndAt: b.courseSessions[0].scheduledEndAt,
        }
      : null,
  }));
}

/** One batch: its schedule (with how many joined each live class) and its students */
async function getBatch(user, batchIdParam, now = new Date()) {
  const lecturer = await lecturerFor(user);
  const batchId = parseId(batchIdParam, "batch id");
  await assertTeaches(lecturer.instructorId, batchId);

  const batch = await prisma.batch.findUnique({
    where: { batchId },
    include: {
      course: {
        select: {
          courseId: true,
          courseName: true,
          durationWeeks: true,
          modules: { where: { status: "ACTIVE" }, orderBy: { moduleOrder: "asc" }, select: { moduleId: true, moduleName: true } },
        },
      },
      courseSessions: { orderBy: { scheduledStartAt: "asc" } },
      enrollments: {
        where: ACTIVE_ENROLLMENT,
        include: {
          student: {
            select: {
              studentId: true,
              studentCode: true,
              user: { select: { fullName: true, email: true, phone: true, status: true } },
            },
          },
        },
        orderBy: { enrolledAt: "asc" },
      },
    },
  });
  if (!batch) throw new NotFoundError("Batch not found");

  const sessionIds = batch.courseSessions.map((s) => s.sessionId);
  const joins = sessionIds.length
    ? await prisma.liveRoomJoin.findMany({
        where: { courseSessionId: { in: sessionIds }, isHost: false },
        select: { courseSessionId: true, userId: true },
      })
    : [];
  const attendees = new Map();
  for (const j of joins) {
    if (!attendees.has(j.courseSessionId)) attendees.set(j.courseSessionId, new Set());
    attendees.get(j.courseSessionId).add(j.userId);
  }
  // Per student: how many live classes they joined
  const joinedByUser = new Map();
  for (const [, users] of attendees) for (const uid of users) joinedByUser.set(uid, (joinedByUser.get(uid) || 0) + 1);

  const studentUserIds = await prisma.student.findMany({
    where: { studentId: { in: batch.enrollments.map((e) => e.student.studentId) } },
    select: { studentId: true, userId: true },
  });
  const userIdByStudent = new Map(studentUserIds.map((s) => [s.studentId, s.userId]));
  const heldSessions = batch.courseSessions.filter(
    (s) => s.status !== "CANCELLED" && new Date(s.scheduledStartAt).getTime() <= now.getTime()
  ).length;

  return {
    batchId: batch.batchId,
    batchName: batch.batchName,
    courseId: batch.courseId,
    courseName: batch.course?.courseName ?? null,
    status: batch.status,
    startDate: batch.startDate,
    endDate: batch.endDate,
    heldSessions,
    /** The course's modules: materials and recordings are filed under one */
    modules: batch.course?.modules ?? [],
    /** How many weeks the course runs: materials are filed under one of them */
    durationWeeks: batch.course?.durationWeeks ?? null,
    sessions: batch.courseSessions.map((s) => {
      const window = liveClassroomService.windowFor(s.scheduledStartAt, s.scheduledEndAt);
      return {
        sessionId: s.sessionId,
        sessionNumber: s.sessionNumber,
        title: s.title,
        scheduledStartAt: s.scheduledStartAt,
        scheduledEndAt: s.scheduledEndAt,
        status: s.status,
        // Whether the lecturer can open the live classroom for it right now
        liveState:
          s.status === "CANCELLED"
            ? "CANCELLED"
            : s.actualStartAt && !s.actualEndAt
              ? "OPEN"
              : liveClassroomService.stateOf(window, true, now),
        mode: s.liveUrl ? "zoom" : "room",
        zoomUrl: s.liveUrl || null,
        actualStartAt: s.actualStartAt,
        actualEndAt: s.actualEndAt,
        joinedCount: attendees.get(s.sessionId)?.size ?? 0,
      };
    }),
    students: batch.enrollments.map((e) => ({
      studentId: e.student.studentId,
      studentCode: e.student.studentCode,
      fullName: e.student.user.fullName,
      email: e.student.user.email,
      phone: e.student.user.phone,
      enrollmentStatus: e.status,
      liveClassesJoined: joinedByUser.get(userIdByStudent.get(e.student.studentId)) ?? 0,
    })),
  };
}

/** Dashboard: the lecturer, a few numbers and the next classes */
async function getOverview(user, now = new Date()) {
  const lecturer = await lecturerFor(user);
  const [batches, classes] = await Promise.all([listBatches(user, now), liveClassroomService.listForUser(user, now)]);
  const upcoming = classes.filter((c) => c.state !== "ENDED" && c.state !== "CANCELLED");
  const weekAhead = now.getTime() + 7 * 24 * 60 * 60 * 1000;
  return {
    lecturer: {
      fullName: lecturer.user.fullName,
      email: lecturer.user.email,
      phone: lecturer.user.phone,
      specialization: lecturer.specialization,
    },
    stats: {
      batches: batches.length,
      activeBatches: batches.filter((b) => b.status === "ACTIVE").length,
      students: batches.reduce((sum, b) => sum + b.studentCount, 0),
      classesThisWeek: upcoming.filter((c) => new Date(c.startsAt).getTime() <= weekAhead).length,
    },
    nextClasses: upcoming.slice(0, 5),
  };
}

/** The lecturer changes their own password */
async function changePassword(user, body = {}) {
  await lecturerFor(user);
  const { currentPassword, newPassword } = body;
  if (!currentPassword || !newPassword) throw new BadRequestError("Enter your current and new password");
  if (String(newPassword).length < 8) throw new BadRequestError("The new password must be at least 8 characters long");
  if (String(newPassword).length > 128) throw new BadRequestError("The new password must be at most 128 characters long");
  const row = await prisma.user.findUnique({ where: { userId: user.userId }, select: { passwordHash: true } });
  const ok = row?.passwordHash && (await bcrypt.compare(String(currentPassword), row.passwordHash));
  if (!ok) throw new BadRequestError("Your current password is not correct");
  await prisma.user.update({
    where: { userId: user.userId },
    data: { passwordHash: await bcrypt.hash(String(newPassword), BCRYPT_SALT_ROUNDS) },
  });
  return { changed: true };
}

module.exports = { listBatches, getBatch, getOverview, changePassword, taughtBatchIds };
