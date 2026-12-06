/**
 * IN-MEMORY UNIT TESTS: offer types and installment plans
 * Early-bird and seat-limited offers, the full-payment-only rule, and how a registration's fee
 * is split into installments. No database.
 *
 * Run: node tests/offers_and_installments.test.js
 */
const assert = require("assert");
const { quoteCoursePrice, isOfferRunning, isOfferFull, offerAppliesToPayment } = require("../src/utils/coursePricing");
const { splitFee, scheduleFrom, partsFor } = require("../src/utils/registrationInstallments");

const now = new Date("2026-12-05T10:00:00Z");
const course = { price: 9000, deliveryOptions: [{ format: "ONLINE", mode: "GROUP", price: 9000, isActive: true }] };
const offer = (extra = {}) => ({
  offerId: 1,
  startsAt: new Date("2026-12-01T00:00:00Z"),
  endsAt: new Date("2026-12-10T18:29:00Z"),
  cancelledAt: null,
  offerType: "EARLY_BIRD",
  seatLimit: null,
  fullPaymentOnly: true,
  prices: [{ format: "ONLINE", mode: "GROUP", offerPrice: 7500 }],
  ...extra,
});

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("early bird: full payment gets the offer price until the end date", () => {
  const q = quoteCoursePrice({ course, offers: [offer()], team: "ONLINE_GROUP", at: now });
  assert.strictEqual(q.price, 7500);
  const after = quoteCoursePrice({ course, offers: [offer()], team: "ONLINE_GROUP", at: new Date("2026-12-11T00:00:00Z") });
  assert.strictEqual(after.price, 9000);
});

test("full-payment-only offers do not apply to installment plans", () => {
  assert.strictEqual(quoteCoursePrice({ course, offers: [offer()], team: "ONLINE_GROUP", at: now, paymentType: "TWO_INSTALLMENTS" }).price, 9000);
  assert.strictEqual(quoteCoursePrice({ course, offers: [offer()], team: "ONLINE_GROUP", at: now, paymentType: "MONTHLY" }).price, 9000);
  const forAll = offer({ fullPaymentOnly: false });
  assert.strictEqual(quoteCoursePrice({ course, offers: [forAll], team: "ONLINE_GROUP", at: now, paymentType: "MONTHLY" }).price, 7500);
  assert.strictEqual(offerAppliesToPayment(offer(), "FULL_PAYMENT"), true);
});

test("seat-limited: runs while seats are left, stops when they are taken", () => {
  const open = offer({ offerType: "SEAT_LIMITED", seatLimit: 10, seatsTaken: 9 });
  assert.strictEqual(isOfferRunning(open, now), true);
  const full = offer({ offerType: "SEAT_LIMITED", seatLimit: 10, seatsTaken: 10 });
  assert.strictEqual(isOfferFull(full), true);
  assert.strictEqual(isOfferRunning(full, now), false);
  assert.strictEqual(quoteCoursePrice({ course, offers: [full], team: "ONLINE_GROUP", at: now }).price, 9000);
  // Seats counted by the database come as _count.enrollments
  assert.strictEqual(isOfferFull(offer({ offerType: "SEAT_LIMITED", seatLimit: 2, _count: { enrollments: 2 } })), true);
  // An early-bird offer never fills up
  assert.strictEqual(isOfferFull(offer({ seatLimit: 1, seatsTaken: 5 })), false);
});

test("installments: full, two and monthly splits add up to the fee", () => {
  assert.deepStrictEqual(splitFee({ paymentType: "FULL_PAYMENT", total: 7500 }).map((p) => p.amount), [7500]);
  assert.deepStrictEqual(splitFee({ paymentType: "TWO_INSTALLMENTS", total: 9000 }).map((p) => p.amount), [4500, 4500]);
  assert.deepStrictEqual(splitFee({ paymentType: "MONTHLY", total: 9000, durationWeeks: 12 }).map((p) => p.amount), [3000, 3000, 3000]);
  const odd = splitFee({ paymentType: "MONTHLY", total: 10000, durationWeeks: 12 }).map((p) => p.amount);
  assert.deepStrictEqual(odd, [3333, 3333, 3334]);
  assert.strictEqual(partsFor("MONTHLY", 3), 2, "at least two monthly payments");
});

test("installment due dates: first now, then every 30 days from confirmation", () => {
  const parts = scheduleFrom(splitFee({ paymentType: "MONTHLY", total: 12000, durationWeeks: 12 }), new Date("2026-12-12T15:00:00Z"));
  assert.deepStrictEqual(parts.map((p) => p.dueDate.toISOString().slice(0, 10)), ["2026-12-12", "2027-01-11", "2027-02-10"]);
});

let failed = 0;
for (const t of tests) {
  try {
    t.fn();
    console.log(`  ✓ ${t.name}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${t.name}\n    ${err.message}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
