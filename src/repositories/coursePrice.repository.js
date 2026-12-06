const prisma = require("../config/db");

/**
 * Queries behind what a course costs a student (see src/utils/coursePricing.js for the rules).
 * Every function takes an optional transaction client so callers can run it inside their own.
 */

const ENROLLMENT_PRICING_SELECT = {
  enrollmentId: true,
  listPrice: true,
  offerPrice: true,
  priceLockedAt: true,
  courseOfferId: true,
  courseOffer: { select: { offerId: true, startsAt: true, endsAt: true, cancelledAt: true } },
  batch: { select: { course: { select: { courseId: true, price: true } } } },
  payments: { select: { paymentId: true, status: true, paidAt: true } },
  paymentInstallments: {
    select: { installmentId: true, installmentNo: true, amountDue: true, status: true },
    orderBy: { installmentNo: "asc" },
  },
};

/**
 * A course's main prices and the offer running at `at` (if any), to quote a new enrollment
 * @param {number} courseId
 * @param {Date} at
 */
async function findCoursePricing(courseId, at, db = prisma) {
  return db.course.findUnique({
    where: { courseId },
    select: {
      courseId: true,
      price: true,
      isFree: true,
      deliveryOptions: { select: { format: true, mode: true, price: true, isActive: true } },
      offers: {
        where: { cancelledAt: null, startsAt: { lte: at }, endsAt: { gt: at } },
        include: {
          prices: true,
          // Seats taken by a seat-limited offer: students who paid at the offer price
          _count: { select: { enrollments: { where: { priceLockedAt: { not: null } } } } },
        },
      },
    },
  });
}

/** An enrollment's price snapshot, offer window, payments and installments */
async function findEnrollmentPricing(enrollmentId, db = prisma) {
  return db.enrollment.findUnique({ where: { enrollmentId }, select: ENROLLMENT_PRICING_SELECT });
}

/**
 * Lock the enrollment's offer price for good when a payment started at `startedAt` succeeded
 * while its offer was running. Atomic and idempotent: an enrollment that is already locked, has
 * no offer price, or whose offer had stopped by then is left alone.
 * @returns {Promise<boolean>} whether the price was locked now
 */
async function lockOfferPrice(enrollmentId, startedAt, db = prisma) {
  const result = await db.enrollment.updateMany({
    where: {
      enrollmentId,
      priceLockedAt: null,
      offerPrice: { not: null },
      courseOffer: {
        is: {
          startsAt: { lte: startedAt },
          endsAt: { gt: startedAt },
          OR: [{ cancelledAt: null }, { cancelledAt: { gt: startedAt } }],
        },
      },
    },
    data: { priceLockedAt: startedAt },
  });
  return result.count === 1;
}

/**
 * The offer ended before the student started paying: drop the offer price and move the
 * unpaid installments to their new amounts, in one transaction. Only one caller can win the
 * claim, so a double click cannot scale the installments twice.
 * @param {number} enrollmentId
 * @param {*} expectedOfferPrice the offer price that was read, as a guard against a concurrent change
 * @param {Array<{ installmentId: number, amountDue: number }>} installmentAmounts new amounts for unpaid installments
 * @returns {Promise<boolean>} whether this call applied the change
 */
async function expireOfferPrice(enrollmentId, expectedOfferPrice, installmentAmounts) {
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.enrollment.updateMany({
      where: { enrollmentId, priceLockedAt: null, offerPrice: expectedOfferPrice },
      data: { offerPrice: null },
    });
    if (claimed.count !== 1) return false;

    for (const { installmentId, amountDue } of installmentAmounts) {
      await tx.paymentInstallment.updateMany({
        where: { installmentId, enrollmentId, status: { not: "PAID" } },
        data: { amountDue },
      });
    }
    return true;
  });
}

module.exports = {
  findCoursePricing,
  findEnrollmentPricing,
  lockOfferPrice,
  expireOfferPrice,
};
