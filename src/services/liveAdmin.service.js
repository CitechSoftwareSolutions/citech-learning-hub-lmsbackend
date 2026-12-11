const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const prisma = require("../config/db");
const { BadRequestError, NotFoundError, ConflictError } = require("../utils/errors");
const emailService = require("./email.service");

/**
 * Admin side of the live classroom: lecturer accounts, which batches each lecturer
 * teaches, and which batches hold their classes in the live classroom.
 *
 * A lecturer is a User with role INSTRUCTOR plus an Instructor row. The admin never sets a
 * lecturer's password: like a student, the lecturer gets an email with a one-time link and
 * chooses their own password on the login page. The admin can send a fresh link at any time.
 */

const BCRYPT_SALT_ROUNDS = Number(process.env.BCRYPT_SALT_ROUNDS) || 12;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clean(value, { label, required = false, max = 200 } = {}) {
  const text = value === undefined || value === null ? "" : String(value).trim();
  if (required && !text) throw new BadRequestError(`${label} is required`);
  if (text.length > max) throw new BadRequestError(`${label} must be at most ${max} characters`);
  return text || null;
}

/** A one-time password for the set-password link; the lecturer replaces it on first sign-in */
function temporaryPassword() {
  return `Citech@${crypto.randomBytes(6).toString("hex")}!`;
}

/** Give the lecturer a fresh one-time password and email them the link to set their own */
async function sendSetPasswordEmail(user, { resent }) {
  const initialPassword = temporaryPassword();
  await prisma.user.update({
    where: { userId: user.userId },
    data: { passwordHash: await bcrypt.hash(initialPassword, BCRYPT_SALT_ROUNDS) },
  });
  try {
    const result = await emailService.sendLecturerSetPasswordEmail({
      to: user.email,
      fullName: user.fullName,
      initialPassword,
      resent,
    });
    return { sent: Boolean(result?.sent), error: result?.sent ? undefined : result?.error };
  } catch (err) {
    console.error("[liveAdmin] set-password email failed:", err.message);
    return { sent: false, error: err.message };
  }
}

function formatLecturer(instructor) {
  return {
    instructorId: instructor.instructorId,
    userId: instructor.userId,
    fullName: instructor.user.fullName,
    email: instructor.user.email,
    phone: instructor.user.phone,
    status: instructor.user.status,
    specialization: instructor.specialization,
    /** Courses taught as a whole (every batch of the course), chosen on the course form */
    courses: (instructor.lecturerAssignments || [])
      .filter((a) => !a.batchId && a.course)
      .map((a) => ({ courseId: a.course.courseId, courseName: a.course.courseName })),
    batches: (instructor.lecturerAssignments || [])
      .filter((a) => a.batch)
      .map((a) => ({
        batchId: a.batch.batchId,
        batchName: a.batch.batchName,
        courseName: a.batch.course?.courseName ?? null,
      })),
  };
}

const LECTURER_INCLUDE = {
  user: { select: { fullName: true, email: true, phone: true, status: true } },
  lecturerAssignments: {
    include: {
      course: { select: { courseId: true, courseName: true } },
      batch: { select: { batchId: true, batchName: true, course: { select: { courseName: true } } } },
    },
  },
};

async function listLecturers() {
  const [rows, rates] = await Promise.all([
    prisma.instructor.findMany({
      include: LECTURER_INCLUDE,
      orderBy: { user: { fullName: "asc" } },
    }),
    require("./lecturerPay.service").currentRates(),
  ]);
  return rows.map((r) => ({ ...formatLecturer(r), currentRate: rates.get(r.instructorId) ?? null }));
}

async function getLecturer(instructorId) {
  const id = Number(instructorId);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestError("Invalid lecturer id");
  const row = await prisma.instructor.findUnique({ where: { instructorId: id }, include: LECTURER_INCLUDE });
  if (!row) throw new NotFoundError("Lecturer not found");
  return row;
}

async function createLecturer(body = {}) {
  const fullName = clean(body.fullName, { label: "Full name", required: true, max: 150 });
  const email = clean(body.email, { label: "Email", required: true }).toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new BadRequestError("Enter a valid email address");
  const phone = clean(body.phone, { label: "Phone", max: 30 });
  const specialization = clean(body.specialization, { label: "Subject", max: 200 });
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) throw new ConflictError("An account with this email address already exists");

  // Nobody knows this password: the set-password email replaces it straight away
  const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), BCRYPT_SALT_ROUNDS);
  const created = await prisma.user.create({
    data: {
      fullName,
      email,
      phone,
      passwordHash,
      role: "INSTRUCTOR",
      status: "ACTIVE",
      instructor: { create: { specialization } },
    },
    include: { instructor: true },
  });
  const emailResult = await sendSetPasswordEmail(created, { resent: false });
  return { ...formatLecturer(await getLecturer(created.instructor.instructorId)), setPasswordEmail: emailResult };
}

/** Send the lecturer a new set-password link (their current password stops working) */
async function resendSetPasswordEmail(instructorId) {
  const lecturer = await getLecturer(instructorId);
  if (lecturer.user.status !== "ACTIVE") throw new BadRequestError("Activate this lecturer before sending a set-password email");
  const emailResult = await sendSetPasswordEmail(
    { userId: lecturer.userId, email: lecturer.user.email, fullName: lecturer.user.fullName },
    { resent: true }
  );
  return { ...formatLecturer(lecturer), setPasswordEmail: emailResult };
}

async function updateLecturer(instructorId, body = {}) {
  const lecturer = await getLecturer(instructorId);
  const userData = {};
  const instructorData = {};
  if (body.fullName !== undefined) userData.fullName = clean(body.fullName, { label: "Full name", required: true, max: 150 });
  if (body.phone !== undefined) userData.phone = clean(body.phone, { label: "Phone", max: 30 });
  if (body.status !== undefined) {
    const status = String(body.status).toUpperCase();
    if (!["ACTIVE", "INACTIVE"].includes(status)) throw new BadRequestError("Status must be ACTIVE or INACTIVE");
    userData.status = status;
  }
  if (body.password !== undefined) {
    throw new BadRequestError("Lecturers set their own password. Send them a set-password email instead.");
  }
  if (body.specialization !== undefined) {
    instructorData.specialization = clean(body.specialization, { label: "Subject", max: 200 });
  }

  await prisma.$transaction([
    ...(Object.keys(userData).length ? [prisma.user.update({ where: { userId: lecturer.userId }, data: userData })] : []),
    ...(Object.keys(instructorData).length
      ? [prisma.instructor.update({ where: { instructorId: lecturer.instructorId }, data: instructorData })]
      : []),
  ]);
  return formatLecturer(await getLecturer(lecturer.instructorId));
}

/** Replace the batches a lecturer teaches */
async function setLecturerBatches(instructorId, body = {}) {
  const lecturer = await getLecturer(instructorId);
  if (!Array.isArray(body.batchIds)) throw new BadRequestError("batchIds must be a list");
  const batchIds = [...new Set(body.batchIds.map(Number))];
  if (batchIds.some((id) => !Number.isInteger(id) || id <= 0)) throw new BadRequestError("Invalid batch id");

  const batches = await prisma.batch.findMany({
    where: { batchId: { in: batchIds } },
    select: { batchId: true, courseId: true },
  });
  if (batches.length !== batchIds.length) throw new NotFoundError("One or more batches were not found");

  await prisma.$transaction([
    prisma.lecturerAssignment.deleteMany({ where: { instructorId: lecturer.instructorId, batchId: { not: null } } }),
    prisma.lecturerAssignment.createMany({
      data: batches.map((b) => ({ instructorId: lecturer.instructorId, courseId: b.courseId, batchId: b.batchId })),
    }),
  ]);
  return formatLecturer(await getLecturer(lecturer.instructorId));
}

/** Every batch with its live-classroom switch and lecturers, for the admin page */
async function listBatches() {
  const rows = await prisma.batch.findMany({
    include: {
      course: { select: { courseId: true, courseName: true } },
      lecturerAssignments: { include: { instructor: { include: { user: { select: { fullName: true } } } } } },
      _count: { select: { courseSessions: true, enrollments: true } },
    },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });
  return rows.map((b) => ({
    batchId: b.batchId,
    batchName: b.batchName,
    courseId: b.courseId,
    courseName: b.course?.courseName ?? null,
    status: b.status,
    startDate: b.startDate,
    endDate: b.endDate,
    sessionCount: b._count.courseSessions,
    studentCount: b._count.enrollments,
    lecturers: b.lecturerAssignments.map((a) => ({
      instructorId: a.instructorId,
      fullName: a.instructor.user.fullName,
    })),
  }));
}

// ── Course lecturers (chosen on the course form) ───────────────────────────

function parseCourseId(courseId) {
  const id = Number(courseId);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestError("Invalid course id");
  return id;
}

/** Lecturers who teach the whole course */
async function getCourseLecturers(courseId) {
  const id = parseCourseId(courseId);
  const rows = await prisma.lecturerAssignment.findMany({
    where: { courseId: id, batchId: null },
    include: { instructor: { include: { user: { select: { fullName: true } } } } },
    orderBy: { assignedAt: "asc" },
  });
  return rows.map((r) => ({ instructorId: r.instructorId, fullName: r.instructor.user.fullName }));
}

/** Replace the lecturers who teach the whole course (they can host every batch's classes) */
async function setCourseLecturers(courseId, body = {}) {
  const id = parseCourseId(courseId);
  if (!Array.isArray(body.instructorIds)) throw new BadRequestError("instructorIds must be a list");
  const instructorIds = [...new Set(body.instructorIds.map(Number))];
  if (instructorIds.some((n) => !Number.isInteger(n) || n <= 0)) throw new BadRequestError("Invalid lecturer id");

  const course = await prisma.course.findUnique({ where: { courseId: id }, select: { courseId: true } });
  if (!course) throw new NotFoundError("Course not found");
  const found = await prisma.instructor.count({ where: { instructorId: { in: instructorIds } } });
  if (found !== instructorIds.length) throw new NotFoundError("One or more lecturers were not found");

  await prisma.$transaction([
    prisma.lecturerAssignment.deleteMany({ where: { courseId: id, batchId: null } }),
    prisma.lecturerAssignment.createMany({
      data: instructorIds.map((instructorId) => ({ instructorId, courseId: id, batchId: null })),
    }),
  ]);
  return getCourseLecturers(id);
}

module.exports = {
  getCourseLecturers,
  setCourseLecturers,
  listLecturers,
  createLecturer,
  updateLecturer,
  resendSetPasswordEmail,
  setLecturerBatches,
  listBatches,
};
