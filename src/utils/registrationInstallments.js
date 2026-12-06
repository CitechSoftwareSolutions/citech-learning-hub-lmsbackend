/**
 * How a website registration's fee is split when the candidate chooses to pay in parts.
 *
 *   FULL_PAYMENT     one payment now
 *   TWO_INSTALLMENTS half now, half 30 days after the registration is confirmed
 *   MONTHLY          one part per month of the course (at least 2), the first now and then every 30 days
 *
 * Amounts are split evenly in whole rupees (cents for other currencies when needed); the rounding
 * remainder goes on the last part so the parts always add up to the fee.
 */

const PAYMENT_TYPES = ["FULL_PAYMENT", "TWO_INSTALLMENTS", "MONTHLY"];
const DAY_MS = 24 * 60 * 60 * 1000;
const STEP_DAYS = 30;

const PLAN_NAMES = { FULL_PAYMENT: "Full Payment", TWO_INSTALLMENTS: "2 Installments", MONTHLY: "Monthly Installments" };

function partsFor(paymentType, durationWeeks) {
  if (paymentType === "TWO_INSTALLMENTS") return 2;
  if (paymentType === "MONTHLY") return Math.max(2, Math.ceil((Number(durationWeeks) || 4) / 4));
  return 1;
}

/**
 * @param {{ paymentType: string, total: number, durationWeeks?: number }} p
 * @returns {Array<{ installmentNo: number, amount: number, dueAfterDays: number }>}
 */
function splitFee({ paymentType = "FULL_PAYMENT", total, durationWeeks }) {
  const n = partsFor(paymentType, durationWeeks);
  const totalCents = Math.round(Number(total) * 100);
  // Whole rupees when the fee divides cleanly enough, otherwise cents
  const unit = totalCents % 100 === 0 ? 100 : 1;
  const each = Math.floor(totalCents / n / unit) * unit;
  return Array.from({ length: n }, (_, i) => ({
    installmentNo: i + 1,
    amount: (i === n - 1 ? totalCents - each * (n - 1) : each) / 100,
    dueAfterDays: i * STEP_DAYS,
  }));
}

/** Sri Lanka time (UTC+05:30): due dates are counted in the academy's calendar days */
const LOCAL_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** The installments with due dates counted from the (Sri Lanka) day the registration is confirmed */
function scheduleFrom(parts, confirmedAt = new Date()) {
  const local = new Date(confirmedAt.getTime() + LOCAL_OFFSET_MS);
  const day = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
  return parts.map((p) => ({ ...p, dueDate: new Date(day.getTime() + p.dueAfterDays * DAY_MS) }));
}

module.exports = { PAYMENT_TYPES, PLAN_NAMES, splitFee, scheduleFrom, partsFor };
