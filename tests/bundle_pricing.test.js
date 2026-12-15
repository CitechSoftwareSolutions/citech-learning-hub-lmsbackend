/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Bundle offers: discount sharing, dates, common options and plans.
 *
 * This suite runs 100% IN-MEMORY: src/utils/bundlePricing.js reads no database.
 */

const assert = require("assert");
const pricing = require("../src/utils/bundlePricing");

const course = (courseId, prices, plans = ["TWO_INSTALLMENTS", "MONTHLY"]) => ({
  courseId,
  deliveryOptions: Object.entries(prices).map(([key, price]) => {
    const [format, mode] = key.split("_");
    return { format, mode, price, isActive: true };
  }),
  paymentOptions: plans.map((paymentType) => ({ paymentType, isEnabled: true })),
});

const A = course(1, { ONLINE_GROUP: 9000, PHYSICAL_GROUP: 12000 });
const B = course(2, { ONLINE_GROUP: 6000 }, ["TWO_INSTALLMENTS"]);
const C = course(3, { ONLINE_GROUP: 5000 });

const now = new Date("2026-12-15T10:00:00Z");
const bundle = {
  fullDiscountType: "AMOUNT",
  fullDiscountValue: 3000,
  fullStartsAt: "2026-12-01T00:00:00Z",
  fullEndsAt: "2026-12-31T00:00:00Z",
  installmentDiscountType: "PERCENT",
  installmentDiscountValue: 10,
  installmentStartsAt: "2026-12-20T00:00:00Z",
  installmentEndsAt: "2027-01-20T00:00:00Z",
  cancelledAt: null,
};

let passed = 0;
const test = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
};

test("only options every course offers", () => {
  assert.deepStrictEqual(pricing.commonOptions([A, B]), ["ONLINE_GROUP"]);
});

test("only plans every course allows", () => {
  assert.deepStrictEqual(pricing.commonPlans([A, B]), ["TWO_INSTALLMENTS"]);
  assert.deepStrictEqual(pricing.commonPlans([A, C]), ["TWO_INSTALLMENTS", "MONTHLY"]);
});

test("amount discount shared by fee, totals exact", () => {
  const q = pricing.quoteBundle({ bundle, courses: [A, B], format: "ONLINE", mode: "GROUP", at: now });
  assert.strictEqual(q.listTotal, 15000);
  assert.strictEqual(q.discount, 3000);
  assert.strictEqual(q.total, 12000);
  assert.deepStrictEqual(q.courses.map((c) => c.price), [7200, 4800]);
});

test("rounding remainder goes on the last course", () => {
  const q = pricing.priceWith({ type: "AMOUNT", value: 1000 }, [A, B, C], "ONLINE", "GROUP");
  const sum = q.courses.reduce((s, c) => s + c.price, 0);
  assert.strictEqual(Math.round(sum * 100) / 100, q.total);
  assert.strictEqual(q.total, 19000);
});

test("percentage discount", () => {
  const q = pricing.priceWith({ type: "PERCENT", value: 10 }, [A, B], "ONLINE", "GROUP");
  assert.strictEqual(q.total, 13500);
});

test("each discount uses its own dates", () => {
  assert.strictEqual(pricing.sideStatus(bundle, "full", now), "RUNNING");
  assert.strictEqual(pricing.sideStatus(bundle, "installment", now), "SCHEDULED");
  assert.strictEqual(pricing.quoteBundle({ bundle, courses: [A, B], format: "ONLINE", mode: "GROUP", paymentType: "TWO_INSTALLMENTS", at: now }), null);
  const later = new Date("2026-12-25T00:00:00Z");
  const q = pricing.quoteBundle({ bundle, courses: [A, B], format: "ONLINE", mode: "GROUP", paymentType: "TWO_INSTALLMENTS", at: later });
  assert.strictEqual(q.total, 13500);
  assert.strictEqual(q.side, "installment");
});

test("ending the bundle stops both discounts", () => {
  const ended = { ...bundle, cancelledAt: "2026-12-10T00:00:00Z" };
  assert.strictEqual(pricing.bundleStatus(ended, now), "ENDED");
  assert.strictEqual(pricing.quoteBundle({ bundle: ended, courses: [A, B], format: "ONLINE", mode: "GROUP", at: now }), null);
});

test("an option one course lacks cannot be priced", () => {
  assert.strictEqual(pricing.quoteBundle({ bundle, courses: [A, B], format: "PHYSICAL", mode: "GROUP", at: now }), null);
});

test("a bundle with one discount only", () => {
  const fullOnly = { ...bundle, installmentDiscountType: null, installmentDiscountValue: null, installmentStartsAt: null, installmentEndsAt: null };
  assert.strictEqual(pricing.sideStatus(fullOnly, "installment", now), null);
  assert.strictEqual(pricing.bundleStatus(fullOnly, now), "RUNNING");
});

console.log(`\nbundle_pricing: ${passed} passed`);
