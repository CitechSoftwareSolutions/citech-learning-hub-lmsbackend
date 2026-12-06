const coursePriceRepository = require("../repositories/coursePrice.repository");
const { quoteCoursePrice, enrollmentPriceDue, offerEffectiveEnd } = require("../utils/coursePricing");

/**
 * What a course costs a student, backed by the database.
 *
 *  quoteForEnrollment   - the price snapshot to save on a new enrollment
 *  priceDue             - what an enrollment owes for its course right now
 *  expireOfferIfUnpaid  - call before starting a payment: an offer that ended before the
 *                         student paid falls back to the main price (installments included)
 *  lockOfferPrice       - call when a payment succeeds: keeps the offer price for good when
 *                         that payment was started while the offer was running
 *
 * The rules themselves live in src/utils/coursePricing.js.
 */

const round2 = (value) => Math.round(value * 100) / 100;

/**
 * The price snapshot for a new enrollment, as enrollment fields.
 * @param {{ courseId: number, team: string, at?: Date, db?: object }} params
 * @returns {Promise<{ fields: { listPrice, offerPrice, courseOfferId }, price: number|null, offerEndsAt: Date|null }>}
 */
async function quoteForEnrollment({ courseId, team, at = new Date(), db, paymentType = "FULL_PAYMENT" }) {
  const course = await coursePriceRepository.findCoursePricing(courseId, at, db);
  if (!course || course.isFree) {
    return { fields: {}, price: course ? 0 : null, offerEndsAt: null };
  }
  const quote = quoteCoursePrice({ course, offers: course.offers, team, at, paymentType });
  return {
    fields: {
      listPrice: quote.listPrice,
      offerPrice: quote.offerPrice,
      courseOfferId: quote.courseOfferId,
    },
    price: quote.price,
    offerEndsAt: quote.offerEndsAt,
  };
}

/**
 * What an already-loaded enrollment owes for its course right now.
 * The enrollment needs listPrice, offerPrice, priceLockedAt, courseOffer and batch.course.price.
 */
function priceDue(enrollment, at = new Date()) {
  return enrollmentPriceDue({ enrollment, coursePrice: enrollment?.batch?.course?.price, at });
}

/**
 * Spread a new total over unpaid installments in proportion to their current amounts,
 * putting the rounding remainder on the last one so the total is exact.
 */
function scaleInstallments(installments, factor) {
  const unpaid = installments.filter((i) => i.status !== "PAID");
  if (unpaid.length === 0) return [];
  const currentTotal = unpaid.reduce((sum, i) => sum + Number(i.amountDue), 0);
  const targetTotal = round2(currentTotal * factor);

  let assigned = 0;
  return unpaid.map((installment, index) => {
    const isLast = index === unpaid.length - 1;
    const amountDue = isLast ? round2(targetTotal - assigned) : round2(Number(installment.amountDue) * factor);
    assigned = round2(assigned + amountDue);
    return { installmentId: installment.installmentId, amountDue };
  });
}

/**
 * When the offer ended before the student started paying, move the enrollment to its main
 * price: the offer price is dropped and unpaid installments are scaled by main / offer price
 * (which keeps custom splits and discounts in proportion).
 *
 * Left alone while a payment started before the offer ended is still pending: that payment
 * may yet succeed and lock the offer price.
 *
 * @param {number} enrollmentId
 * @returns {Promise<boolean>} whether the enrollment was moved to the main price
 */
async function expireOfferIfUnpaid(enrollmentId, now = new Date()) {
  const enrollment = await coursePriceRepository.findEnrollmentPricing(enrollmentId);
  if (!enrollment) return false;

  const due = priceDue(enrollment, now);
  if (!due.offerExpired) return false;

  const offerEnd = offerEffectiveEnd(enrollment.courseOffer);
  const startedInTime = enrollment.payments.some(
    (p) => p.status === "PENDING" && offerEnd && new Date(p.paidAt) < offerEnd
  );
  if (startedInTime) return false;

  const listPrice = Number(enrollment.listPrice);
  const offerPrice = Number(enrollment.offerPrice);
  const factor = offerPrice > 0 ? listPrice / offerPrice : 1;
  const installmentAmounts = scaleInstallments(enrollment.paymentInstallments, factor);

  return coursePriceRepository.expireOfferPrice(enrollmentId, enrollment.offerPrice, installmentAmounts);
}

/**
 * Called inside the transaction that marks a payment successful.
 * @param {object} db         the transaction client
 * @param {number} enrollmentId
 * @param {Date} startedAt    when the student started this payment
 */
async function lockOfferPrice(db, enrollmentId, startedAt) {
  if (!enrollmentId || !startedAt) return false;
  return coursePriceRepository.lockOfferPrice(enrollmentId, new Date(startedAt), db);
}

module.exports = {
  quoteForEnrollment,
  priceDue,
  expireOfferIfUnpaid,
  lockOfferPrice,
  // exported for tests
  scaleInstallments,
};
