/**
 * What a bundle offer costs. Nothing here reads the database.
 *
 * A bundle has up to two discounts, each with its own dates:
 *   full         - for paying the whole bundle at once (FULL_PAYMENT)
 *   installment  - for paying in 2 installments or monthly
 * A discount is an amount (e.g. 5,000 off) or a percentage of the courses' combined fee.
 *
 * The student picks one study option (format x mode) for the whole bundle, so only options
 * that every course in the bundle offers can be chosen. The discount is shared between the
 * courses in proportion to their fees (the rounding remainder goes on the last course), so
 * each course keeps its own price, payment and installments in the LMS.
 */

const round2 = (value) => Math.round(value * 100) / 100;

const toTime = (value) => {
  if (value === null || value === undefined) return null;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
};

const SIDES = ["full", "installment"];

/** Which discount a payment type uses */
function sideFor(paymentType = "FULL_PAYMENT") {
  return !paymentType || paymentType === "FULL_PAYMENT" ? "full" : "installment";
}

/** One discount of a bundle, or null when the bundle does not have it */
function discountOf(bundle, side) {
  const type = bundle?.[`${side}DiscountType`];
  const value = bundle?.[`${side}DiscountValue`];
  const startsAt = bundle?.[`${side}StartsAt`];
  const endsAt = bundle?.[`${side}EndsAt`];
  if (!type || value === null || value === undefined || !startsAt || !endsAt) return null;
  return { type, value: Number(value), startsAt: new Date(startsAt), endsAt: new Date(endsAt) };
}

/** When a discount actually stops: its end date, or earlier if the bundle was ended */
function effectiveEnd(bundle, side) {
  const discount = discountOf(bundle, side);
  if (!discount) return null;
  const ends = discount.endsAt.getTime();
  const cancelled = toTime(bundle.cancelledAt);
  return new Date(cancelled !== null && cancelled < ends ? cancelled : ends);
}

/** SCHEDULED, RUNNING or ENDED for one discount; null when the bundle has no such discount */
function sideStatus(bundle, side, at = new Date()) {
  const discount = discountOf(bundle, side);
  if (!discount) return null;
  const now = toTime(at);
  if (now < discount.startsAt.getTime() && !bundle.cancelledAt) return "SCHEDULED";
  if (now < effectiveEnd(bundle, side).getTime()) return "RUNNING";
  return "ENDED";
}

function isSideRunning(bundle, side, at = new Date()) {
  return sideStatus(bundle, side, at) === "RUNNING";
}

/** The bundle as a whole: RUNNING while either discount runs, SCHEDULED until one starts */
function bundleStatus(bundle, at = new Date()) {
  const statuses = SIDES.map((s) => sideStatus(bundle, s, at)).filter(Boolean);
  if (statuses.includes("RUNNING")) return "RUNNING";
  if (statuses.includes("SCHEDULED")) return "SCHEDULED";
  return "ENDED";
}

/** The amount taken off a combined fee */
function discountAmount(discount, listTotal) {
  if (!discount || !(listTotal > 0)) return 0;
  const raw = discount.type === "PERCENT" ? (listTotal * discount.value) / 100 : discount.value;
  return round2(Math.min(Math.max(raw, 0), listTotal));
}

/** A course's main price for one format x mode, or null when it does not offer it */
function coursePrice(course, format, mode) {
  const option = (course.deliveryOptions || []).find(
    (o) => o.format === format && o.mode === mode && o.isActive !== false
  );
  return option ? Number(option.price) : null;
}

/** The study options every course in the bundle offers, as "FORMAT_MODE" keys */
function commonOptions(courses) {
  if (!Array.isArray(courses) || courses.length === 0) return [];
  const keysOf = (c) =>
    new Set((c.deliveryOptions || []).filter((o) => o.isActive !== false && Number(o.price) > 0).map((o) => `${o.format}_${o.mode}`));
  const [first, ...rest] = courses.map(keysOf);
  return [...first].filter((key) => rest.every((set) => set.has(key))).sort();
}

/** The installment plans every course in the bundle allows */
function commonPlans(courses) {
  if (!Array.isArray(courses) || courses.length === 0) return [];
  const plansOf = (c) => new Set((c.paymentOptions || []).filter((o) => o.isEnabled !== false).map((o) => o.paymentType));
  const [first, ...rest] = courses.map(plansOf);
  return ["TWO_INSTALLMENTS", "MONTHLY"].filter((p) => first.has(p) && rest.every((set) => set.has(p)));
}

/**
 * The price of the bundle for one study option and one discount, ignoring dates.
 * @returns {{ listTotal: number, discount: number, total: number,
 *             courses: Array<{ courseId: number, listPrice: number, price: number }> } | null}
 *          null when a course does not offer the option
 */
function priceWith(bundleDiscount, courses, format, mode) {
  const lines = courses.map((c) => ({ courseId: c.courseId, listPrice: coursePrice(c, format, mode) }));
  if (lines.some((l) => !(l.listPrice > 0))) return null;
  const listTotal = round2(lines.reduce((sum, l) => sum + l.listPrice, 0));
  const discount = discountAmount(bundleDiscount, listTotal);

  // Share the discount by fee; the last course takes the rounding remainder
  let given = 0;
  const priced = lines.map((l, index) => {
    const isLast = index === lines.length - 1;
    const share = isLast ? round2(discount - given) : round2((discount * l.listPrice) / listTotal);
    given = round2(given + share);
    return { ...l, price: round2(l.listPrice - share) };
  });
  return { listTotal, discount, total: round2(listTotal - discount), courses: priced };
}

/**
 * What a student pays for the bundle right now.
 * @param {{ bundle: object, courses: object[], format: string, mode: string, paymentType?: string, at?: Date }} p
 * @returns {object|null} the price (see priceWith) plus side and endsAt; null when that discount is not running
 *          or the option is not offered by every course
 */
function quoteBundle({ bundle, courses, format, mode, paymentType = "FULL_PAYMENT", at = new Date() }) {
  const side = sideFor(paymentType);
  if (!isSideRunning(bundle, side, at)) return null;
  const price = priceWith(discountOf(bundle, side), courses, format, mode);
  if (!price || !(price.total > 0)) return null;
  return { ...price, side, endsAt: effectiveEnd(bundle, side) };
}

module.exports = {
  SIDES,
  sideFor,
  discountOf,
  effectiveEnd,
  sideStatus,
  isSideRunning,
  bundleStatus,
  discountAmount,
  coursePrice,
  commonOptions,
  commonPlans,
  priceWith,
  quoteBundle,
};
