/**
 * IN-MEMORY UNIT TESTS: lecturer pay
 * Hourly and revenue-share earnings, rates that change over time, payouts and balance.
 * No database: the statement is built from plain data.
 *
 * Run: node tests/lecturer_pay.test.js
 */
const assert = require("assert");
const dbPath = require.resolve("../src/config/db");
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: {} };
const { _internal } = require("../src/services/lecturerPay.service");
const { rateAt, buildStatement, parsePeriod, unassignedClasses } = _internal;

const d = (s) => new Date(s);
const EPOCH = new Date(0);
const rate = (rateId, payType, value, from = EPOCH) => ({
  rateId,
  payType,
  hourlyRate: payType === "HOURLY" ? value : null,
  revenuePercent: payType === "REVENUE_SHARE" ? value : null,
  currencyCode: "LKR",
  effectiveFrom: from,
  note: null,
  createdAt: from,
});
const lecturer = (instructorId, payRates, payouts = []) => ({
  instructorId,
  user: { fullName: `Lecturer ${instructorId}`, email: `l${instructorId}@x.test`, status: "ACTIVE" },
  payRates,
  payouts,
});
const cls = (sessionId, batchId, start, hours, paidTo) => ({
  sessionId,
  batchId,
  batchName: `B${batchId}`,
  courseName: "Course",
  sessionNumber: sessionId,
  title: null,
  startAt: d(start),
  endAt: new Date(d(start).getTime() + hours * 3600000),
  hours,
  paidTo,
  reason: paidTo ? "CHOSEN" : null,
});
const batchById = new Map([
  [1, { batchId: 1, batchName: "B1", course: { courseName: "Course", currencyCode: "LKR" } }],
  [2, { batchId: 2, batchName: "B2", course: { courseName: "Course", currencyCode: "LKR" } }],
]);
const all = { from: null, to: null };

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("hourly: 1000 LKR per hour × hours taught", () => {
  const data = {
    batchById,
    lecturersOfBatch: new Map([[1, new Set([1])]]),
    classes: [cls(1, 1, "2026-11-01T09:00:00Z", 2, 1), cls(2, 1, "2026-11-08T09:00:00Z", 1.5, 1), cls(3, 1, "2026-11-09T09:00:00Z", 3, 2)],
    payments: [{ amount: 50000, paidAt: d("2026-11-02"), enrollment: { batchId: 1 } }],
  };
  const s = buildStatement(lecturer(1, [rate(1, "HOURLY", 1000)]), data, all);
  assert.strictEqual(s.hours, 3.5);
  assert.deepStrictEqual(s.earned, { LKR: 3500 });
  assert.strictEqual(s.revenueShare.length, 0, "an hourly lecturer gets no revenue share");
});

test("revenue share: 30% of what students paid into the lecturer's batches", () => {
  const data = {
    batchById,
    lecturersOfBatch: new Map([[1, new Set([2])], [2, new Set([3])]]),
    classes: [cls(1, 1, "2026-11-01T09:00:00Z", 2, 2)],
    payments: [
      { amount: 45000, paidAt: d("2026-11-02"), enrollment: { batchId: 1 } },
      { amount: 55000, paidAt: d("2026-11-03"), enrollment: { batchId: 1 } },
      { amount: 99999, paidAt: d("2026-11-03"), enrollment: { batchId: 2 } },
    ],
  };
  const s = buildStatement(lecturer(2, [rate(1, "REVENUE_SHARE", 30)]), data, all);
  assert.deepStrictEqual(s.earned, { LKR: 30000 });
  assert.strictEqual(s.revenueShare[0].collected, 100000);
  assert.deepStrictEqual(s.revenueShare[0].percents, [30]);
  assert.strictEqual(s.hourly.length, 0, "a revenue-share lecturer is not paid by the hour");
});

test("a new rate only applies from its start date", () => {
  const rates = [rate(1, "HOURLY", 1000), rate(2, "HOURLY", 1500, d("2026-11-05T00:00:00Z"))];
  assert.strictEqual(rateAt(rates, d("2026-11-04")).rateId, 1);
  assert.strictEqual(rateAt(rates, d("2026-11-06")).rateId, 2);
  const data = {
    batchById,
    lecturersOfBatch: new Map([[1, new Set([1])]]),
    classes: [cls(1, 1, "2026-11-01T09:00:00Z", 2, 1), cls(2, 1, "2026-11-08T09:00:00Z", 2, 1)],
    payments: [],
  };
  assert.deepStrictEqual(buildStatement(lecturer(1, rates), data, all).earned, { LKR: 5000 });
});

test("work before any rate is counted as missing a rate, not paid", () => {
  const data = {
    batchById,
    lecturersOfBatch: new Map([[1, new Set([1])]]),
    classes: [cls(1, 1, "2026-11-01T09:00:00Z", 2, 1)],
    payments: [],
  };
  const s = buildStatement(lecturer(1, [rate(1, "HOURLY", 1000, d("2026-12-01"))]), data, all);
  assert.deepStrictEqual(s.earned, {});
  assert.strictEqual(s.missingRate.classes, 1);
});

test("period filters earnings; balance is all-time earned minus paid out", () => {
  const data = {
    batchById,
    lecturersOfBatch: new Map([[1, new Set([1])]]),
    classes: [cls(1, 1, "2026-10-10T09:00:00Z", 2, 1), cls(2, 1, "2026-11-10T09:00:00Z", 2, 1)],
    payments: [],
  };
  const payouts = [{ amount: 1500, currencyCode: "LKR", paidOn: d("2026-11-01") }];
  const s = buildStatement(lecturer(1, [rate(1, "HOURLY", 1000)], payouts), data, parsePeriod({ from: "2026-11-01", to: "2026-11-30" }));
  assert.deepStrictEqual(s.earned, { LKR: 2000 });
  assert.deepStrictEqual(s.earnedAllTime, { LKR: 4000 });
  assert.deepStrictEqual(s.balance, { LKR: 2500 });
});

test("classes with no lecturer to pay are listed for the admin", () => {
  const data = { classes: [cls(1, 1, "2026-11-01T09:00:00Z", 2, null), cls(2, 1, "2026-11-02T09:00:00Z", 2, 1)] };
  assert.deepStrictEqual(unassignedClasses(data, all).map((c) => c.sessionId), [1]);
});

test("the period must end after it starts", () => {
  assert.throws(() => parsePeriod({ from: "2026-11-10", to: "2026-11-01" }));
});

(async () => {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`  ✓ ${t.name}`);
    } catch (err) {
      failed += 1;
      console.log(`  ✗ ${t.name}\n    ${err.message}`);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
