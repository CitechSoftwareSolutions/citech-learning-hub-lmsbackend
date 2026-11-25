const prisma = require("../config/db");

const PAID = "PAID";

/**
 * Number of paid (seat-holding) bookings per mock exam.
 * @param {number[]} mockExamIds
 * @returns {Promise<Map<number, number>>}
 */
async function countPaidBookings(mockExamIds) {
  if (mockExamIds.length === 0) return new Map();
  const rows = await prisma.mockExamBooking.groupBy({
    by: ["mockExamId"],
    where: { mockExamId: { in: mockExamIds }, status: PAID },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.mockExamId, row._count._all]));
}

async function listExams({ status, upcomingOnly = false } = {}) {
  const where = {};
  if (status) where.status = status;
  // An admin can keep an exam public after its date (keepPublicAfterDate)
  if (upcomingOnly) where.OR = [{ examDate: { gte: new Date() } }, { keepPublicAfterDate: true }];
  return prisma.mockExam.findMany({
    where,
    orderBy: upcomingOnly ? [{ isFeatured: "desc" }, { examDate: "asc" }] : { examDate: "desc" },
    include: { _count: { select: { paperQuestions: true } } },
  });
}

async function findExamById(mockExamId) {
  return prisma.mockExam.findUnique({ where: { mockExamId }, include: { _count: { select: { paperQuestions: true } } } });
}

async function createExam(data) {
  return prisma.mockExam.create({ data, include: { _count: { select: { paperQuestions: true } } } });
}

async function updateExam(mockExamId, data) {
  return prisma.mockExam.update({ where: { mockExamId }, data, include: { _count: { select: { paperQuestions: true } } } });
}

/**
 * Delete an exam together with its unpaid booking attempts. Callers must have
 * checked that no booking holds a seat.
 */
async function deleteExam(mockExamId) {
  return prisma.$transaction(async (tx) => {
    await tx.mockExamBooking.deleteMany({ where: { mockExamId, status: { not: PAID } } });
    return tx.mockExam.delete({ where: { mockExamId } });
  });
}

async function createBooking(data) {
  return prisma.mockExamBooking.create({ data, include: { mockExam: true } });
}

async function findBookingByReference(reference) {
  return prisma.mockExamBooking.findUnique({ where: { reference }, include: { mockExam: true } });
}

async function findBookingById(bookingId) {
  return prisma.mockExamBooking.findUnique({ where: { bookingId }, include: { mockExam: true } });
}

async function findPaidBookingByEmail(mockExamId, email) {
  return prisma.mockExamBooking.findFirst({
    where: { mockExamId, status: PAID, email: { equals: email, mode: "insensitive" } },
  });
}

/** An unpaid registration by the same person (same email, same LMS account or none) */
async function findOpenBooking(mockExamId, email, studentId) {
  return prisma.mockExamBooking.findFirst({
    where: {
      mockExamId,
      studentId: studentId ?? null,
      status: { in: ["PENDING", "FAILED"] },
      email: { equals: email, mode: "insensitive" },
    },
    orderBy: { createdAt: "desc" },
  });
}

async function updateBooking(bookingId, data) {
  return prisma.mockExamBooking.update({ where: { bookingId }, data, include: { mockExam: true } });
}

/**
 * Mark a booking paid and give it the exam's next seat number.
 *
 * The exam row is locked for the length of the transaction so two payments
 * confirmed at the same moment can never receive the same seat. Calling it
 * again for a booking that is already paid returns it unchanged.
 *
 * @param {number} bookingId
 * @returns {Promise<{booking: object, newlyPaid: boolean}>}
 */
async function confirmBookingPaid(bookingId) {
  return prisma.$transaction(async (tx) => {
    const current = await tx.mockExamBooking.findUnique({ where: { bookingId } });
    await tx.$queryRaw`SELECT mock_exam_id FROM mock_exams WHERE mock_exam_id = ${current.mockExamId} FOR UPDATE`;

    const fresh = await tx.mockExamBooking.findUnique({ where: { bookingId }, include: { mockExam: true } });
    if (fresh.status === PAID) return { booking: fresh, newlyPaid: false };

    const { _max } = await tx.mockExamBooking.aggregate({
      where: { mockExamId: fresh.mockExamId, slotNumber: { not: null } },
      _max: { slotNumber: true },
    });

    const booking = await tx.mockExamBooking.update({
      where: { bookingId },
      data: { status: PAID, slotNumber: (_max.slotNumber || 0) + 1, paidAt: new Date() },
      include: { mockExam: true },
    });
    return { booking, newlyPaid: true };
  });
}

/**
 * Bookings of one exam for the admin view: seat holders first by seat, then
 * unpaid attempts newest first.
 */
async function listBookings(mockExamId, { status, search } = {}) {
  const where = { mockExamId };
  if (status) where.status = status;
  if (search) {
    where.OR = [
      { firstName: { contains: search, mode: "insensitive" } },
      { lastName: { contains: search, mode: "insensitive" } },
      { email: { contains: search, mode: "insensitive" } },
      { phone: { contains: search, mode: "insensitive" } },
    ];
  }
  return prisma.mockExamBooking.findMany({
    where,
    orderBy: [{ slotNumber: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }],
    include: { student: { select: { studentCode: true } } },
  });
}

async function countBookingsByStatus(mockExamId) {
  const rows = await prisma.mockExamBooking.groupBy({
    by: ["status"],
    where: { mockExamId },
    _count: { _all: true },
  });
  return Object.fromEntries(rows.map((row) => [row.status, row._count._all]));
}

async function listStudentPaidBookings(studentId) {
  return prisma.mockExamBooking.findMany({
    where: { studentId, status: PAID },
    orderBy: { paidAt: "desc" },
    include: { mockExam: true },
  });
}

/** A student's unpaid registrations for exams that have not happened yet, newest first */
async function listStudentOpenBookings(studentId) {
  return prisma.mockExamBooking.findMany({
    where: { studentId, status: { in: ["PENDING", "FAILED"] }, mockExam: { OR: [{ examDate: { gte: new Date() } }, { keepPublicAfterDate: true }] } },
    orderBy: { createdAt: "desc" },
    include: { mockExam: true },
  });
}

module.exports = {
  findOpenBooking,
  listStudentOpenBookings,
  countPaidBookings,
  listExams,
  findExamById,
  createExam,
  updateExam,
  deleteExam,
  createBooking,
  findBookingByReference,
  findBookingById,
  findPaidBookingByEmail,
  updateBooking,
  confirmBookingPaid,
  listBookings,
  countBookingsByStatus,
  listStudentPaidBookings,
};
