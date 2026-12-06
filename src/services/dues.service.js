const prisma = require("../config/db");
const bankTransferEmails = require("./bankTransferEmails.service");
const settingsRepository = require("../repositories/settings.repository");
const { FRONTEND_URL } = require("../config/env");
const { BadRequestError } = require("../utils/errors");

/**
 * Students' unpaid installments, for the admin: who owes what and by when, and reminder emails
 * (one email per student listing everything they owe). Overdue installments already lock the
 * student's LMS access (paymentAccess.service); this is how the admin chases them.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const VIEWS = ["overdue", "upcoming", "all"];
const MAX_REMIND = 500;

/** Unpaid and not covered by a slip waiting for approval */
const UNPAID = { status: { in: ["UNPAID", "OVERDUE"] } };

/** How many days ahead an installment counts as "due soon" (Settings → payment reminder days, at least 7) */
async function upcomingWindowDays() {
  const settings = await settingsRepository.getSystemSettings();
  const days = Number(settings?.payment?.installmentReminderDays);
  return Math.max(7, Number.isFinite(days) ? days : 7);
}

function whereFor(view, days, query) {
  const now = new Date();
  const soon = new Date(now.getTime() + days * DAY_MS);
  const due = view === "overdue" ? { dueDate: { lt: now } } : view === "upcoming" ? { dueDate: { gte: now, lte: soon } } : {};
  const enrollment = {};
  const courseId = Number(query.courseId);
  if (Number.isInteger(courseId) && courseId > 0) enrollment.batch = { courseId };
  const search = query.search ? String(query.search).trim().slice(0, 100) : "";
  if (search) {
    enrollment.student = {
      OR: [
        { studentCode: { contains: search, mode: "insensitive" } },
        { user: { fullName: { contains: search, mode: "insensitive" } } },
        { user: { email: { contains: search, mode: "insensitive" } } },
      ],
    };
  }
  return { ...UNPAID, ...due, ...(Object.keys(enrollment).length ? { enrollment } : {}) };
}

const INCLUDE = {
  enrollment: {
    select: {
      enrollmentId: true,
      student: { select: { studentId: true, studentCode: true, user: { select: { fullName: true, email: true, phone: true } } } },
      batch: { select: { batchId: true, batchName: true, course: { select: { courseId: true, courseName: true, currencyCode: true } } } },
    },
  },
  slips: { where: { payment: { status: "PENDING" } }, select: { slipId: true }, take: 1 },
};

function toRow(inst, now = new Date()) {
  const due = new Date(inst.dueDate);
  const ms = due.getTime() - now.getTime();
  const e = inst.enrollment;
  return {
    installmentId: inst.installmentId,
    installmentNo: inst.installmentNo,
    amountDue: Number(inst.amountDue),
    currencyCode: e.batch?.course?.currencyCode || "LKR",
    dueDate: inst.dueDate,
    overdue: due < now,
    daysOverdue: due < now ? Math.max(1, Math.floor(-ms / DAY_MS)) : 0,
    daysLeft: due >= now ? Math.max(0, Math.ceil(ms / DAY_MS)) : 0,
    lastReminderAt: inst.lastReminderAt,
    slipWaiting: inst.slips.length > 0,
    student: {
      studentId: e.student.studentId,
      studentCode: e.student.studentCode,
      fullName: e.student.user.fullName,
      email: e.student.user.email,
      phone: e.student.user.phone,
    },
    course: { courseId: e.batch?.course?.courseId ?? null, courseName: e.batch?.course?.courseName ?? null },
    batch: { batchId: e.batch?.batchId ?? null, batchName: e.batch?.batchName ?? null },
  };
}

/**
 * GET /api/admin/dues?view=overdue|upcoming|all&search=&courseId=&page=&limit=
 * Overdue first, then by due date.
 */
async function listDues(query = {}) {
  const view = VIEWS.includes(query.view) ? query.view : "overdue";
  const days = await upcomingWindowDays();
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(200, Math.max(1, Number.parseInt(query.limit, 10) || 50));
  const where = whereFor(view, days, query);
  const now = new Date();
  const [rows, total, overdueAgg, upcomingAgg] = await Promise.all([
    prisma.paymentInstallment.findMany({ where, include: INCLUDE, orderBy: [{ dueDate: "asc" }], skip: (page - 1) * limit, take: limit }),
    prisma.paymentInstallment.count({ where }),
    prisma.paymentInstallment.aggregate({ where: whereFor("overdue", days, query), _count: { _all: true }, _sum: { amountDue: true } }),
    prisma.paymentInstallment.aggregate({ where: whereFor("upcoming", days, query), _count: { _all: true }, _sum: { amountDue: true } }),
  ]);
  return {
    view,
    upcomingDays: days,
    items: rows.map((r) => toRow(r, now)),
    summary: {
      overdue: { count: overdueAgg._count._all, amount: Number(overdueAgg._sum.amountDue || 0) },
      upcoming: { count: upcomingAgg._count._all, amount: Number(upcomingAgg._sum.amountDue || 0) },
    },
    pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

/**
 * POST /api/admin/dues/remind { installmentIds: [] }
 * One email per student, listing every chosen installment of theirs. Installments that were paid
 * meanwhile are skipped.
 */
async function sendReminders(body = {}) {
  const ids = Array.isArray(body.installmentIds) ? [...new Set(body.installmentIds.map(Number))] : [];
  if (ids.length === 0) throw new BadRequestError("Choose at least one student to remind");
  if (ids.some((id) => !Number.isInteger(id) || id <= 0)) throw new BadRequestError("Invalid installment id");
  if (ids.length > MAX_REMIND) throw new BadRequestError(`At most ${MAX_REMIND} reminders at a time`);

  const rows = await prisma.paymentInstallment.findMany({ where: { installmentId: { in: ids }, ...UNPAID }, include: INCLUDE });
  const now = new Date();
  const byStudent = new Map();
  for (const r of rows.map((x) => toRow(x, now))) {
    if (!byStudent.has(r.student.studentId)) byStudent.set(r.student.studentId, { student: r.student, items: [] });
    byStudent.get(r.student.studentId).items.push(r);
  }

  const payUrl = `${FRONTEND_URL.replace(/\/$/, "")}/student/payments`;
  const results = await Promise.all(
    [...byStudent.values()].map(async ({ student, items }) => {
      const result = await bankTransferEmails
        .sendDueReminder({ to: student.email, fullName: student.fullName, items, payUrl })
        .catch((err) => ({ sent: false, error: err.message }));
      if (result?.sent !== false) {
        await prisma.paymentInstallment.updateMany({
          where: { installmentId: { in: items.map((i) => i.installmentId) } },
          data: { lastReminderAt: now },
        });
      }
      return { studentId: student.studentId, fullName: student.fullName, sent: result?.sent !== false, error: result?.error };
    })
  );
  return {
    students: results.length,
    sent: results.filter((r) => r.sent).length,
    failed: results.filter((r) => !r.sent),
    skipped: ids.length - rows.length,
  };
}

/** A student's own installments due within the warning window (shown as a banner in the LMS) */
async function upcomingForStudent(studentId) {
  const days = await upcomingWindowDays();
  const now = new Date();
  const rows = await prisma.paymentInstallment.findMany({
    where: { ...UNPAID, dueDate: { gte: now, lte: new Date(now.getTime() + days * DAY_MS) }, enrollment: { studentId } },
    include: INCLUDE,
    orderBy: { dueDate: "asc" },
  });
  return rows.map((r) => {
    const row = toRow(r, now);
    return {
      installmentId: row.installmentId,
      installmentNo: row.installmentNo,
      amountDue: row.amountDue,
      currencyCode: row.currencyCode,
      dueDate: row.dueDate,
      daysLeft: row.daysLeft,
      slipWaiting: row.slipWaiting,
      courseName: row.course.courseName,
    };
  });
}

module.exports = { listDues, sendReminders, upcomingForStudent };
