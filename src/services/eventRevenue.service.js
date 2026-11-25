const prisma = require("../config/db");
const { BadRequestError } = require("../utils/errors");

/**
 * Money taken for workshops and mock exams.
 *
 * These are paid through their own booking tables, not through `payments`, so the course finance
 * figures never saw them. A booking counts once it is PAID, on the day it was paid. A paid booking
 * with no money attached (a complimentary seat) is not revenue and is left out everywhere.
 */

const KINDS = {
  WORKSHOP: { label: "Workshops", singular: "Workshop" },
  MOCK_EXAM: { label: "Mock exams", singular: "Mock exam" },
};

const money = (value) => Math.round(Number(value || 0) * 100) / 100;

const PAID_ONLY = { status: "PAID", amount: { gt: 0 } };

/**
 * Every paid workshop and mock exam booking.
 * @returns {Promise<Array<{kind: string, eventId: number, title: string, amount: number, paidAt: Date, reference: string, name: string, email: string}>>}
 */
async function listPaidBookings() {
  const [workshops, mockExams] = await Promise.all([
    prisma.workshopBooking.findMany({
      where: PAID_ONLY,
      select: {
        bookingId: true, workshopId: true, amount: true, currencyCode: true, paidAt: true, createdAt: true,
        reference: true, orderId: true, slotNumber: true, source: true,
        firstName: true, lastName: true, email: true, phone: true,
        workshop: { select: { title: true, startsAt: true, venue: true } },
      },
    }),
    prisma.mockExamBooking.findMany({
      where: PAID_ONLY,
      select: {
        bookingId: true, mockExamId: true, amount: true, currencyCode: true, paidAt: true, createdAt: true,
        reference: true, orderId: true, slotNumber: true, source: true,
        firstName: true, lastName: true, email: true, phone: true,
        mockExam: { select: { title: true, examDate: true, venue: true } },
      },
    }),
  ]);

  const shape = (kind, eventId, event, b) => ({
    kind,
    bookingId: b.bookingId,
    eventId,
    title: event.title,
    startsAt: event.startsAt || event.examDate || null,
    venue: event.venue || null,
    amount: money(b.amount),
    currencyCode: b.currencyCode || null,
    paidAt: b.paidAt || b.createdAt,
    reference: b.reference,
    orderId: b.orderId || null,
    slotNumber: b.slotNumber ?? null,
    bookingSource: b.source || null,
    name: [b.firstName, b.lastName].filter(Boolean).join(" "),
    email: b.email,
    phone: b.phone || null,
  });

  return [
    ...workshops.map((b) => shape("WORKSHOP", b.workshopId, b.workshop, b)),
    ...mockExams.map((b) => shape("MOCK_EXAM", b.mockExamId, b.mockExam, b)),
  ];
}

const inRange = (row, from, to) => (!from || row.paidAt >= from) && (!to || row.paidAt <= to);

/** Total and count for one kind of event, or for both */
function totalOf(rows, kind) {
  const picked = kind ? rows.filter((r) => r.kind === kind) : rows;
  return { amount: money(picked.reduce((sum, r) => sum + r.amount, 0)), count: picked.length };
}

/**
 * The per-event figures: one row per workshop or mock exam that took money, biggest first.
 */
function byEvent(rows) {
  const map = new Map();
  for (const r of rows) {
    const key = `${r.kind}:${r.eventId}`;
    const entry = map.get(key) || { kind: r.kind, eventId: r.eventId, title: r.title, revenue: 0, bookings: 0 };
    entry.revenue = money(entry.revenue + r.amount);
    entry.bookings += 1;
    map.set(key, entry);
  }
  return [...map.values()].sort((a, b) => b.revenue - a.revenue);
}

/**
 * A paid booking as a finance payment row.
 *
 * The Payments screen shows one list for the whole system, so a booking is presented in the same
 * shape as a course payment and tagged with its source. It has no enrollment or installments: the
 * guest bought a seat at an event, not a place on a course.
 */
function toPaymentRecord(row) {
  return {
    id: `${row.kind}-${row.bookingId}`,
    paymentId: null,
    source: row.kind,
    amount: row.amount,
    currencyCode: row.currencyCode,
    paymentMethod: "Online",
    transactionRef: row.orderId || row.reference,
    status: "SUCCESS",
    paidAt: row.paidAt,
    discountOfferId: null,
    discountAmount: null,
    event: {
      kind: row.kind,
      eventId: row.eventId,
      title: row.title,
      startsAt: row.startsAt,
      venue: row.venue,
    },
    booking: {
      bookingId: row.bookingId,
      reference: row.reference,
      slotNumber: row.slotNumber,
      source: row.bookingSource,
    },
    student: {
      studentId: null,
      studentCode: null,
      fullName: row.name || null,
      email: row.email || null,
    },
    enrollment: {
      enrollmentId: null,
      studentId: null,
      studentName: row.name || null,
      studentEmail: row.email || null,
      studentCode: null,
      batchId: null,
      batchName: KINDS[row.kind].singular,
      courseId: null,
      courseName: row.title,
    },
  };
}

/** The shape of a booking in the dashboard's "recent payments" list */
function asRecentPayment(row) {
  const payment = toPaymentRecord(row);
  return {
    paymentId: payment.id,
    transactionRef: payment.transactionRef,
    amount: payment.amount,
    paymentMethod: payment.paymentMethod,
    status: payment.status,
    paidAt: payment.paidAt,
    source: payment.source,
    student: payment.student,
    course: { courseId: null, courseName: payment.event.title },
    batch: { batchId: null, batchName: KINDS[row.kind].singular },
  };
}

function parseBound(value, label) {
  if (value === undefined || value === null || value === "") return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) throw new BadRequestError(`Invalid ${label}. Use an ISO 8601 date`);
  return date;
}

/**
 * Admin view: what workshops and mock exams earned in a date range.
 * `payments` is the same money as one row per booking, for the Payments screen.
 * @param {{startDate?: string, endDate?: string}} query
 */
async function getEventRevenue(query = {}) {
  const from = parseBound(query.startDate, "startDate");
  const to = parseBound(query.endDate, "endDate");
  const all = await listPaidBookings();
  const rows = all.filter((r) => inRange(r, from, to));
  const newestFirst = [...rows].sort((a, b) => b.paidAt - a.paidAt);

  return {
    period: {
      workshops: totalOf(rows, "WORKSHOP"),
      mockExams: totalOf(rows, "MOCK_EXAM"),
      total: totalOf(rows),
    },
    allTime: {
      workshops: totalOf(all, "WORKSHOP"),
      mockExams: totalOf(all, "MOCK_EXAM"),
      total: totalOf(all),
    },
    events: byEvent(rows),
    payments: newestFirst.map(toPaymentRecord),
    recent: newestFirst
      .slice(0, 50)
      .map((r) => ({ kind: r.kind, title: r.title, name: r.name, email: r.email, amount: r.amount, paidAt: r.paidAt, reference: r.reference })),
  };
}

module.exports = { listPaidBookings, inRange, totalOf, byEvent, toPaymentRecord, asRecentPayment, getEventRevenue };
