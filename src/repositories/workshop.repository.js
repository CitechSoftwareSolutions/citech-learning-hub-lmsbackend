const prisma = require("../config/db");

const PAID = "PAID";

/**
 * Number of paid (seat-holding) bookings per workshop.
 * @param {number[]} workshopIds
 * @returns {Promise<Map<number, number>>}
 */
async function countPaidBookings(workshopIds) {
  if (workshopIds.length === 0) return new Map();
  const rows = await prisma.workshopBooking.groupBy({
    by: ["workshopId"],
    where: { workshopId: { in: workshopIds }, status: PAID },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.workshopId, row._count._all]));
}

async function listWorkshops({ status, upcomingOnly = false } = {}) {
  const where = {};
  if (status) where.status = status;
  // An admin can keep an workshop public after its date (keepPublicAfterDate)
  if (upcomingOnly) where.OR = [{ startsAt: { gte: new Date() } }, { keepPublicAfterDate: true }];
  return prisma.workshop.findMany({
    where,
    orderBy: upcomingOnly ? [{ isFeatured: "desc" }, { startsAt: "asc" }] : { startsAt: "desc" },
  });
}

async function findWorkshopById(workshopId) {
  return prisma.workshop.findUnique({ where: { workshopId } });
}

async function createWorkshop(data) {
  return prisma.workshop.create({ data });
}

async function updateWorkshop(workshopId, data) {
  return prisma.workshop.update({ where: { workshopId }, data });
}

/**
 * Delete an workshop together with its unpaid booking attempts. Callers must have
 * checked that no booking holds a seat.
 */
async function deleteWorkshop(workshopId) {
  return prisma.$transaction(async (tx) => {
    await tx.workshopBooking.deleteMany({ where: { workshopId, status: { not: PAID } } });
    return tx.workshop.delete({ where: { workshopId } });
  });
}

async function createBooking(data) {
  return prisma.workshopBooking.create({ data, include: { workshop: true } });
}

async function findBookingByReference(reference) {
  return prisma.workshopBooking.findUnique({
    where: { reference },
    include: { workshop: true, slips: { orderBy: { uploadedAt: "desc" }, take: 1 } },
  });
}

async function findBookingById(bookingId) {
  return prisma.workshopBooking.findUnique({ where: { bookingId }, include: { workshop: true } });
}

async function findPaidBookingByEmail(workshopId, email) {
  return prisma.workshopBooking.findFirst({
    where: { workshopId, status: PAID, email: { equals: email, mode: "insensitive" } },
  });
}

/** An unpaid registration by the same person (same email, same LMS account or none) */
async function findOpenBooking(workshopId, email, studentId) {
  return prisma.workshopBooking.findFirst({
    where: {
      workshopId,
      studentId: studentId ?? null,
      status: { in: ["PENDING", "FAILED"] },
      email: { equals: email, mode: "insensitive" },
    },
    orderBy: { createdAt: "desc" },
  });
}

async function updateBooking(bookingId, data) {
  return prisma.workshopBooking.update({ where: { bookingId }, data, include: { workshop: true } });
}

/**
 * Mark a booking paid and give it the workshop's next seat number.
 *
 * The workshop row is locked for the length of the transaction so two payments
 * confirmed at the same moment can never receive the same seat. Calling it
 * again for a booking that is already paid returns it unchanged.
 *
 * @param {number} bookingId
 * @returns {Promise<{booking: object, newlyPaid: boolean}>}
 */
async function confirmBookingPaid(bookingId) {
  return prisma.$transaction(async (tx) => {
    const current = await tx.workshopBooking.findUnique({ where: { bookingId } });
    await tx.$queryRaw`SELECT workshop_id FROM workshops WHERE workshop_id = ${current.workshopId} FOR UPDATE`;

    const fresh = await tx.workshopBooking.findUnique({ where: { bookingId }, include: { workshop: true } });
    if (fresh.status === PAID) return { booking: fresh, newlyPaid: false };

    const { _max } = await tx.workshopBooking.aggregate({
      where: { workshopId: fresh.workshopId, slotNumber: { not: null } },
      _max: { slotNumber: true },
    });

    const booking = await tx.workshopBooking.update({
      where: { bookingId },
      data: { status: PAID, slotNumber: (_max.slotNumber || 0) + 1, paidAt: new Date() },
      include: { workshop: true },
    });
    return { booking, newlyPaid: true };
  });
}

/**
 * Bookings of one workshop for the admin view: seat holders first by seat, then
 * unpaid attempts newest first.
 */
async function listBookings(workshopId, { status, search } = {}) {
  const where = { workshopId };
  if (status) where.status = status;
  if (search) {
    where.OR = [
      { firstName: { contains: search, mode: "insensitive" } },
      { lastName: { contains: search, mode: "insensitive" } },
      { email: { contains: search, mode: "insensitive" } },
      { phone: { contains: search, mode: "insensitive" } },
    ];
  }
  return prisma.workshopBooking.findMany({
    where,
    orderBy: [{ slotNumber: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }],
    include: { student: { select: { studentCode: true } } },
  });
}

async function countBookingsByStatus(workshopId) {
  const rows = await prisma.workshopBooking.groupBy({
    by: ["status"],
    where: { workshopId },
    _count: { _all: true },
  });
  return Object.fromEntries(rows.map((row) => [row.status, row._count._all]));
}

async function listStudentPaidBookings(studentId) {
  return prisma.workshopBooking.findMany({
    where: { studentId, status: PAID },
    orderBy: { paidAt: "desc" },
    include: { workshop: true },
  });
}

/** A student's unpaid registrations for workshops that have not happened yet, newest first */
async function listStudentOpenBookings(studentId) {
  return prisma.workshopBooking.findMany({
    where: { studentId, status: { in: ["PENDING", "FAILED"] }, workshop: { OR: [{ startsAt: { gte: new Date() } }, { keepPublicAfterDate: true }] } },
    orderBy: { createdAt: "desc" },
    include: { workshop: true },
  });
}

module.exports = {
  findOpenBooking,
  listStudentOpenBookings,
  countPaidBookings,
  listWorkshops,
  findWorkshopById,
  createWorkshop,
  updateWorkshop,
  deleteWorkshop,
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
