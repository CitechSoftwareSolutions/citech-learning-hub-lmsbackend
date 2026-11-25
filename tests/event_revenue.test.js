/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Workshop and mock exam takings in the finance figures: the event revenue summary and the
 * admin dashboard, which must add them to the course payments.
 *
 * This suite runs 100% IN-MEMORY. ZERO connection to DATABASE_URL / PostgreSQL / Neon.
 */

const assert = require("assert");

const day = (d) => new Date(Date.UTC(2026, 9, d, 10, 0, 0));
const workshopRows = [
  { bookingId: 1, workshopId: 1, amount: "5000.00", currencyCode: "LKR", paidAt: day(10), createdAt: day(9), reference: "w1", orderId: "WS1T1", slotNumber: 1, source: "WEBSITE", firstName: "Ann", lastName: "A", email: "a@x.com", workshop: { title: "Practical Skills", startsAt: day(30), venue: "Hall A" } },
  { bookingId: 2, workshopId: 1, amount: "5000.00", currencyCode: "LKR", paidAt: day(20), createdAt: day(19), reference: "w2", orderId: null, slotNumber: 2, source: "LMS", firstName: "Ben", lastName: "B", email: "b@x.com", workshop: { title: "Practical Skills", startsAt: day(30), venue: "Hall A" } },
  // A complimentary seat: PAID but no money, so never revenue
  { bookingId: 3, workshopId: 1, amount: "0.00", currencyCode: "LKR", paidAt: day(21), createdAt: day(21), reference: "w3", orderId: null, slotNumber: 3, source: "LMS", firstName: "Dee", lastName: "D", email: "d@x.com", workshop: { title: "Practical Skills", startsAt: day(30), venue: "Hall A" } },
];
const mockRows = [
  { bookingId: 1, mockExamId: 7, amount: "3000.00", currencyCode: "LKR", paidAt: null, createdAt: day(12), reference: "m1", orderId: "MX1T1", slotNumber: 1, source: "WEBSITE", firstName: "Cy", lastName: "C", email: "c@x.com", mockExam: { title: "Theory Mock", examDate: day(31), venue: "Hall B" } },
];

/** The service asks the database to drop non-revenue rows; the fake honours that filter */
const matchesWhere = (rows, where) =>
  rows.filter((r) => (where.amount?.gt == null ? true : Number(r.amount) > where.amount.gt));

const fakeDb = {
  workshopBooking: { findMany: async ({ where }) => { assert.strictEqual(where.status, "PAID"); return matchesWhere(workshopRows, where); } },
  mockExamBooking: { findMany: async ({ where }) => { assert.strictEqual(where.status, "PAID"); return matchesWhere(mockRows, where); } },
};
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = { id: dbModulePath, filename: dbModulePath, loaded: true, exports: fakeDb };

const eventRevenue = require("../src/services/eventRevenue.service");
const adminRepository = require("../src/repositories/admin.repository");
const adminService = require("../src/services/admin.service");

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`  ❌ ${name}`);
    console.log(`     ${error.message}`);
    failed += 1;
  }
}

async function run() {
  console.log("\n" + "=".repeat(80));
  console.log("EVENT REVENUE — IN-MEMORY TESTS");
  console.log("=".repeat(80) + "\n");

  await test("1. all-time totals split workshops and mock exams", async () => {
    const data = await eventRevenue.getEventRevenue({});
    assert.deepStrictEqual(data.allTime.workshops, { amount: 10000, count: 2 });
    assert.deepStrictEqual(data.allTime.mockExams, { amount: 3000, count: 1 });
    assert.deepStrictEqual(data.allTime.total, { amount: 13000, count: 3 });
  });

  await test("2. a date range only counts bookings paid inside it; a booking without paidAt uses its creation date", async () => {
    const data = await eventRevenue.getEventRevenue({ startDate: day(11).toISOString(), endDate: day(15).toISOString() });
    assert.deepStrictEqual(data.period.workshops, { amount: 0, count: 0 });
    assert.deepStrictEqual(data.period.mockExams, { amount: 3000, count: 1 });
  });

  await test("3. events are listed per workshop / mock exam, biggest first", async () => {
    const { events } = await eventRevenue.getEventRevenue({});
    assert.deepStrictEqual(events.map((e) => [e.kind, e.title, e.revenue, e.bookings]), [
      ["WORKSHOP", "Practical Skills", 10000, 2],
      ["MOCK_EXAM", "Theory Mock", 3000, 1],
    ]);
  });

  await test("4. a bad date is refused", async () => {
    await assert.rejects(() => eventRevenue.getEventRevenue({ startDate: "nope" }), (e) => e.statusCode === 400);
  });

  await test("5. every paid booking is also returned as a finance payment row", async () => {
    const { payments } = await eventRevenue.getEventRevenue({});
    assert.strictEqual(payments.length, 3);
    const workshop = payments.find((p) => p.id === "WORKSHOP-1");
    assert.strictEqual(workshop.source, "WORKSHOP");
    assert.strictEqual(workshop.paymentId, null);
    assert.strictEqual(workshop.status, "SUCCESS");
    assert.strictEqual(workshop.paymentMethod, "Online");
    assert.strictEqual(workshop.amount, 5000);
    assert.strictEqual(workshop.currencyCode, "LKR");
    assert.strictEqual(workshop.transactionRef, "WS1T1");
    assert.strictEqual(workshop.enrollment.enrollmentId, null);
    assert.strictEqual(workshop.enrollment.courseName, "Practical Skills");
    assert.strictEqual(workshop.enrollment.batchName, "Workshop");
    assert.strictEqual(workshop.enrollment.studentName, "Ann A");
    assert.strictEqual(workshop.event.venue, "Hall A");
    assert.strictEqual(workshop.booking.slotNumber, 1);

    const exam = payments.find((p) => p.id === "MOCK_EXAM-1");
    assert.strictEqual(exam.enrollment.batchName, "Mock exam");
    assert.strictEqual(exam.event.title, "Theory Mock");

    // A booking without an order id falls back to its own reference
    const noOrder = payments.find((p) => p.id === "WORKSHOP-2");
    assert.strictEqual(noOrder.transactionRef, "w2");
  });

  await test("6. a zero-value booking is not a payment", async () => {
    const { payments } = await eventRevenue.getEventRevenue({});
    assert.ok(!payments.some((p) => p.id === "WORKSHOP-3"));
    assert.ok(!payments.some((p) => p.amount === 0));
  });

  await test("7. the payments array follows the chosen date range", async () => {
    const { payments } = await eventRevenue.getEventRevenue({
      startDate: day(11).toISOString(),
      endDate: day(15).toISOString(),
    });
    assert.deepStrictEqual(payments.map((p) => p.id), ["MOCK_EXAM-1"]);
  });

  await test("8. the dashboard adds event takings to the course payments", async () => {
    const real = new Date();
    const today = new Date(Date.UTC(real.getUTCFullYear(), real.getUTCMonth(), real.getUTCDate(), 6, 0, 0));
    workshopRows[0].paidAt = today; // paid inside "this month"
    workshopRows[1].paidAt = new Date(Date.UTC(2020, 0, 1)); // long ago: all-time only
    mockRows[0].paidAt = today;
    Object.assign(adminRepository, {
      getSummaryMetrics: async () => ({ totalRevenue: 20000, periodRevenue: 15000, periodPaymentsCount: 2 }),
      getRevenueData: async () => [{ amount: "15000", paidAt: today }],
      getAllInstallments: async () => [],
      getRevenueByCourse: async () => [],
      getRecentPayments: async () => [],
      getPaymentAlerts: async () => ({ overdueInstallments: [], dueSoonInstallments: [] }),
      getTrendingCourses: async () => [],
      getBatchOverview: async () => [],
      getUpcomingEvents: async () => [],
      getRecentSystemActivities: async () => [],
      getAttentionRequired: async () => [],
      getStudentEnrollmentTrend: async () => ({ users: [], enrollments: [] }),
    });
    const dash = await adminService.getAdminDashboard({ timeRange: "month" });
    assert.strictEqual(dash.summaryMetrics.totalRevenue, 20000 + 13000);
    assert.strictEqual(dash.summaryMetrics.periodRevenue, 15000 + 5000 + 3000);
    assert.strictEqual(dash.summaryMetrics.periodPaymentsCount, 4);
    assert.strictEqual(dash.revenueAnalytics.totalPeriodRevenue, 23000);
    const bySource = Object.fromEntries(dash.revenueAnalytics.revenueBySource.map((s) => [s.source, s.revenue]));
    assert.deepStrictEqual(bySource, { COURSE: 15000, WORKSHOP: 5000, MOCK_EXAM: 3000 });
    assert.strictEqual(dash.revenueAnalytics.chartSeries.reduce((sum, p) => sum + p.revenue, 0), 23000);
    assert.strictEqual(dash.revenueAnalytics.revenueByEvent.length, 2);
    assert.ok(dash.recentPayments.some((p) => p.source === "WORKSHOP" && p.course.courseName === "Practical Skills"));
    assert.ok(dash.recentPayments.some((p) => p.source === "MOCK_EXAM"));
  });

  console.log("\n" + "=".repeat(80));
  console.log(`EVENT REVENUE TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");
  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  console.error("Test runner crashed:", error);
  process.exit(1);
});
