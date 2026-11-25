/**
 * Unit tests for src/utils/coursePricing.js: main prices, limited-time offers and the
 * "pay before the offer ends" lock. Pure functions, so no database or server is needed.
 *
 * Run: npm run test:course-pricing
 */
const assert = require("assert");

// Never let this suite reach a database: coursePrice.service is tested with a stubbed repository
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = { id: dbModulePath, filename: dbModulePath, loaded: true, exports: {} };
const coursePriceRepository = require("../src/repositories/coursePrice.repository");
const coursePriceService = require("../src/services/coursePrice.service");

const {
  isOfferRunning,
  findRunningOffer,
  listPriceFor,
  quoteCoursePrice,
  enrollmentPriceDue,
  shouldLockOfferPrice,
} = require("../src/utils/coursePricing");

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-10-13T10:00:00.000Z");
const at = (offsetMs) => new Date(NOW.getTime() + offsetMs);

const course = {
  courseId: 1,
  price: "100000.00",
  deliveryOptions: [
    { format: "ONLINE", mode: "GROUP", price: "100000.00", isActive: true },
    { format: "ONLINE", mode: "INDIVIDUAL", price: "150000.00", isActive: true },
    { format: "PHYSICAL", mode: "GROUP", price: "120000.00", isActive: true },
    { format: "PHYSICAL", mode: "INDIVIDUAL", price: "180000.00", isActive: false },
  ],
};

const runningOffer = {
  offerId: 7,
  startsAt: at(-DAY),
  endsAt: at(DAY),
  cancelledAt: null,
  prices: [
    { format: "ONLINE", mode: "GROUP", offerPrice: "80000.00" },
    { format: "PHYSICAL", mode: "GROUP", offerPrice: "130000.00" }, // not cheaper: ignored
  ],
};

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
    passed++;
  } catch (err) {
    console.error(`  FAIL  ${name}\n        ${err.message}`);
    failed++;
  }
}

console.log("Course pricing rules");

// ---- offer window ----
test("offer runs from startsAt (inclusive) to endsAt (exclusive)", () => {
  assert.strictEqual(isOfferRunning(runningOffer, NOW), true);
  assert.strictEqual(isOfferRunning(runningOffer, runningOffer.startsAt), true);
  assert.strictEqual(isOfferRunning(runningOffer, runningOffer.endsAt), false);
  assert.strictEqual(isOfferRunning(runningOffer, at(-2 * DAY)), false);
});

test("a cancelled offer is not running", () => {
  assert.strictEqual(isOfferRunning({ ...runningOffer, cancelledAt: at(-1000) }, NOW), false);
});

test("findRunningOffer skips ended and scheduled offers", () => {
  const ended = { ...runningOffer, offerId: 1, startsAt: at(-5 * DAY), endsAt: at(-3 * DAY) };
  const scheduled = { ...runningOffer, offerId: 2, startsAt: at(3 * DAY), endsAt: at(5 * DAY) };
  assert.strictEqual(findRunningOffer([ended, scheduled], NOW), null);
  assert.strictEqual(findRunningOffer([ended, runningOffer, scheduled], NOW).offerId, 7);
});

// ---- main price ----
test("main price comes from the team's delivery option", () => {
  assert.strictEqual(listPriceFor(course, "ONLINE_INDIVIDUAL"), 150000);
  assert.strictEqual(listPriceFor(course, "PHYSICAL_GROUP"), 120000);
});

test("main price falls back to Course.price for an inactive or missing option", () => {
  assert.strictEqual(listPriceFor(course, "PHYSICAL_INDIVIDUAL"), 100000);
  assert.strictEqual(listPriceFor({ price: "5000" }, "ONLINE_GROUP"), 5000);
});

// ---- registration quote ----
test("registering during an offer quotes the offer price", () => {
  const q = quoteCoursePrice({ course, offers: [runningOffer], team: "ONLINE_GROUP", at: NOW });
  assert.deepStrictEqual(
    { listPrice: q.listPrice, offerPrice: q.offerPrice, courseOfferId: q.courseOfferId, price: q.price },
    { listPrice: 100000, offerPrice: 80000, courseOfferId: 7, price: 80000 }
  );
});

test("a team the offer does not cover pays the main price", () => {
  const q = quoteCoursePrice({ course, offers: [runningOffer], team: "ONLINE_INDIVIDUAL", at: NOW });
  assert.strictEqual(q.price, 150000);
  assert.strictEqual(q.courseOfferId, null);
});

test("an offer price that is not cheaper than the main price is ignored", () => {
  const q = quoteCoursePrice({ course, offers: [runningOffer], team: "PHYSICAL_GROUP", at: NOW });
  assert.strictEqual(q.price, 120000);
  assert.strictEqual(q.offerPrice, null);
});

test("registering after the offer ended quotes the main price", () => {
  const q = quoteCoursePrice({ course, offers: [runningOffer], team: "ONLINE_GROUP", at: at(2 * DAY) });
  assert.strictEqual(q.price, 100000);
});

// ---- what an enrollment owes ----
const offerEnrollment = {
  listPrice: "100000.00",
  offerPrice: "80000.00",
  priceLockedAt: null,
  courseOffer: runningOffer,
};

test("unpaid offer enrollment owes the offer price while the offer runs", () => {
  const due = enrollmentPriceDue({ enrollment: offerEnrollment, coursePrice: "100000", at: NOW });
  assert.strictEqual(due.amount, 80000);
  assert.strictEqual(due.source, "OFFER");
});

test("unpaid offer enrollment owes the main price once the offer ended", () => {
  const due = enrollmentPriceDue({ enrollment: offerEnrollment, coursePrice: "100000", at: at(2 * DAY) });
  assert.strictEqual(due.amount, 100000);
  assert.strictEqual(due.offerExpired, true);
});

test("ending the offer early (cancel) also reverts unpaid enrollments", () => {
  const cancelled = { ...offerEnrollment, courseOffer: { ...runningOffer, cancelledAt: at(-1000) } };
  assert.strictEqual(enrollmentPriceDue({ enrollment: cancelled, coursePrice: "100000", at: NOW }).amount, 100000);
});

test("a locked offer price holds after the offer ended (installments keep it)", () => {
  const locked = { ...offerEnrollment, priceLockedAt: at(-1000) };
  const due = enrollmentPriceDue({ enrollment: locked, coursePrice: "100000", at: at(30 * DAY) });
  assert.strictEqual(due.amount, 80000);
  assert.strictEqual(due.source, "OFFER");
});

test("an enrollment from before offers existed bills Course.price", () => {
  const legacy = { listPrice: null, offerPrice: null, priceLockedAt: null, courseOffer: null };
  const due = enrollmentPriceDue({ enrollment: legacy, coursePrice: "95000.00", at: NOW });
  assert.strictEqual(due.amount, 95000);
  assert.strictEqual(due.source, "COURSE");
});

test("an enrollment without an offer owes its main price snapshot, not today's Course.price", () => {
  const plain = { listPrice: "100000.00", offerPrice: null, priceLockedAt: null, courseOffer: null };
  assert.strictEqual(enrollmentPriceDue({ enrollment: plain, coursePrice: "110000", at: NOW }).amount, 100000);
});

// ---- locking ----
test("a payment started before the offer ends locks the price", () => {
  assert.strictEqual(shouldLockOfferPrice(offerEnrollment, at(DAY - 60 * 1000)), true);
});

test("a payment started after the offer ended does not lock", () => {
  assert.strictEqual(shouldLockOfferPrice(offerEnrollment, at(DAY)), false);
});

test("an offer ended early still counts for a payment started before it was ended", () => {
  const endedEarly = { ...offerEnrollment, courseOffer: { ...runningOffer, cancelledAt: at(60 * 1000) } };
  assert.strictEqual(shouldLockOfferPrice(endedEarly, NOW), true);
  assert.strictEqual(shouldLockOfferPrice(endedEarly, at(2 * 60 * 1000)), false);
});

test("the offer end reported is the earlier of endsAt and cancelledAt", () => {
  const endedEarly = { ...offerEnrollment, courseOffer: { ...runningOffer, cancelledAt: at(60 * 1000) } };
  const due = enrollmentPriceDue({ enrollment: endedEarly, coursePrice: "100000", at: NOW });
  assert.strictEqual(due.offerEndsAt.getTime(), at(60 * 1000).getTime());
});

test("an already locked or non-offer enrollment is not locked again", () => {
  assert.strictEqual(shouldLockOfferPrice({ ...offerEnrollment, priceLockedAt: NOW }, NOW), false);
  assert.strictEqual(shouldLockOfferPrice({ ...offerEnrollment, offerPrice: null }, NOW), false);
});

// ---- moving an unpaid enrollment to the main price (coursePrice.service) ----
test("unpaid installments scale to the main price and the total stays exact", () => {
  const scaled = coursePriceService.scaleInstallments(
    [
      { installmentId: 1, amountDue: "26666.67", status: "UNPAID" },
      { installmentId: 2, amountDue: "26666.67", status: "UNPAID" },
      { installmentId: 3, amountDue: "26666.66", status: "UNPAID" },
    ],
    100000 / 80000
  );
  const total = scaled.reduce((sum, i) => sum + i.amountDue, 0);
  assert.strictEqual(Math.round(total * 100) / 100, 100000);
  assert.deepStrictEqual(scaled.map((i) => i.installmentId), [1, 2, 3]);
});

test("paid installments are never rescaled", () => {
  const scaled = coursePriceService.scaleInstallments(
    [
      { installmentId: 1, amountDue: "40000.00", status: "PAID" },
      { installmentId: 2, amountDue: "40000.00", status: "UNPAID" },
    ],
    1.25
  );
  assert.deepStrictEqual(scaled, [{ installmentId: 2, amountDue: 50000 }]);
});

async function testAsync(name, fn) {
  try {
    await fn();
    console.log(`  PASS  ${name}`);
    passed++;
  } catch (err) {
    console.error(`  FAIL  ${name}\n        ${err.message}`);
    failed++;
  }
}

function stubEnrollment(enrollment) {
  const calls = { expired: null };
  coursePriceRepository.findEnrollmentPricing = async () => enrollment;
  coursePriceRepository.expireOfferPrice = async (id, expected, amounts) => {
    calls.expired = { id, expected, amounts };
    return true;
  };
  return calls;
}

const endedOfferEnrollment = (overrides = {}) => ({
  enrollmentId: 42,
  listPrice: "100000.00",
  offerPrice: "80000.00",
  priceLockedAt: null,
  courseOffer: { startsAt: at(-5 * DAY), endsAt: at(-DAY), cancelledAt: null },
  batch: { course: { courseId: 1, price: "100000.00" } },
  payments: [],
  paymentInstallments: [
    { installmentId: 1, installmentNo: 1, amountDue: "40000.00", status: "UNPAID" },
    { installmentId: 2, installmentNo: 2, amountDue: "40000.00", status: "UNPAID" },
  ],
  ...overrides,
});

(async () => {
  await testAsync("an unpaid enrollment whose offer ended moves to the main price", async () => {
    const calls = stubEnrollment(endedOfferEnrollment());
    assert.strictEqual(await coursePriceService.expireOfferIfUnpaid(42, NOW), true);
    assert.strictEqual(calls.expired.expected, "80000.00");
    assert.deepStrictEqual(calls.expired.amounts, [
      { installmentId: 1, amountDue: 50000 },
      { installmentId: 2, amountDue: 50000 },
    ]);
  });

  await testAsync("a payment started before the offer ended and still pending holds the offer", async () => {
    const pending = [{ paymentId: 7, status: "PENDING", paidAt: at(-DAY - 60 * 1000) }];
    const calls = stubEnrollment(endedOfferEnrollment({ payments: pending }));
    assert.strictEqual(await coursePriceService.expireOfferIfUnpaid(42, NOW), false);
    assert.strictEqual(calls.expired, null);
  });

  await testAsync("a locked or still-running offer is left alone", async () => {
    let calls = stubEnrollment(endedOfferEnrollment({ priceLockedAt: at(-2 * DAY) }));
    assert.strictEqual(await coursePriceService.expireOfferIfUnpaid(42, NOW), false);
    assert.strictEqual(calls.expired, null);

    const running = { startsAt: at(-DAY), endsAt: at(DAY), cancelledAt: null };
    calls = stubEnrollment(endedOfferEnrollment({ courseOffer: running }));
    assert.strictEqual(await coursePriceService.expireOfferIfUnpaid(42, NOW), false);
    assert.strictEqual(calls.expired, null);
  });

  await testAsync("an enrollment without an offer price is left alone", async () => {
    const calls = stubEnrollment(endedOfferEnrollment({ offerPrice: null }));
    assert.strictEqual(await coursePriceService.expireOfferIfUnpaid(42, NOW), false);
    assert.strictEqual(calls.expired, null);
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
