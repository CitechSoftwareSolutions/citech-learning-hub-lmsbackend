/**
 * Payment handling tests (admin lists / summaries; card payment is switched off).
 *
 * These run WITHOUT a database: DATABASE_URL is forced to an unreachable address
 * and every repository method is replaced, so the tests can never touch real
 * data. The repository is faked in memory with the same semantics as the
 * Prisma implementation (claim-once attach, idempotent settle, ...).
 *
 * Run: npm run test:payments
 */
const assert = require("assert");
const http = require("http");

// Never let this suite reach a real database
process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/none";
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test-access-secret";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test-refresh-secret";
delete process.env.PAYMENT_GATEWAY;

// The email service tries to create an Ethereal account on load; keep it offline
require("nodemailer").createTestAccount = async () => {
  throw new Error("offline in tests");
};

const app = require("../src/app");
const { createToken } = require("../src/middleware/auth.middleware");
const repo = require("../src/repositories/payment.repository");
const paymentService = require("../src/services/payment.service");
const { ConflictError } = require("../src/utils/errors");

/* ------------------------------------------------------------------ */
/* Repository: everything throws unless a test provides a fake          */
/* ------------------------------------------------------------------ */

const REPO_METHODS = Object.getOwnPropertyNames(Object.getPrototypeOf(repo)).filter(
  (name) => name !== "constructor" && typeof repo[name] === "function"
);
for (const name of REPO_METHODS) {
  repo[name] = async () => {
    throw new Error(`Unstubbed repository call in test: ${name}`);
  };
}
repo.enrollmentScope = (scope) => Object.getPrototypeOf(repo).enrollmentScope.call(repo, scope);

// Limited-time offer pricing: these enrollments carry no offer snapshot, so nothing is
// expired or locked (the offer rules have their own suites: test:course-pricing / test:course-offers)
const coursePriceRepo = require("../src/repositories/coursePrice.repository");
Object.assign(coursePriceRepo, {
  findCoursePricing: async () => null,
  findEnrollmentPricing: async () => null,
  lockOfferPrice: async () => false,
  expireOfferPrice: async () => false,
});

const calls = { createPending: 0, createPendingEnrollment: 0 };
const db = { installments: new Map(), payments: new Map(), enrollments: new Map(), nextPaymentId: 1000 };

function resetDb() {
  db.installments.clear();
  db.payments.clear();
  db.enrollments.clear();
  db.nextPaymentId = 1000;
  calls.createPending = 0;
  calls.createPendingEnrollment = 0;
}

/** An enrollment (course fee) that may or may not have an installment plan */
function addEnrollment(id, { studentId, price = "25000.00", installments = 0, payments = [] }) {
  db.enrollments.set(id, { enrollmentId: id, studentId, price, installmentCount: installments });
  for (const p of payments) db.payments.set(p.paymentId, { enrollmentId: id, paidAt: new Date(), amount: 0, ...p });
}

function addInstallment(id, { studentId, status = "UNPAID", amountDue = "15000.00", paymentId = null, no = 1 }) {
  db.installments.set(id, {
    installmentId: id,
    enrollmentId: 500 + id,
    installmentNo: no,
    amountDue,
    status,
    paymentId,
    dueDate: new Date("2026-10-05T00:00:00Z"),
    enrollment: {
      enrollmentId: 500 + id,
      studentId,
      status: "ACTIVE",
      batch: { batchName: "Batch A", course: { courseName: "Theory Prep" } },
    },
  });
}

function fakeEnrollmentFlow() {
  repo.findEnrollmentForPayment = async (id) => {
    const e = db.enrollments.get(id);
    if (!e) return null;
    return {
      enrollmentId: id, studentId: e.studentId, status: "ACTIVE",
      batch: { batchName: "Batch A", course: { courseName: "Test Course 1", price: e.price } },
      paymentInstallments: Array.from({ length: e.installmentCount }, (_, i) => ({ installmentId: i + 1 })),
      payments: [...db.payments.values()].filter((p) => p.enrollmentId === id),
    };
  };
  // Same rule as the Prisma version: re-check "in progress" inside the (serialised) transaction
  repo.createPendingEnrollmentPayment = async ({ enrollmentId, amount, paymentMethod, transactionRef, pendingSince }) => {
    calls.createPendingEnrollment += 1;
    const inFlight = [...db.payments.values()].some(
      (p) => p.enrollmentId === enrollmentId && p.status === "PENDING" && p.paidAt >= pendingSince
    );
    if (inFlight) throw new ConflictError("A payment for this course is already in progress. Please wait a few minutes and try again.");
    const payment = { paymentId: db.nextPaymentId++, enrollmentId, amount, paymentMethod, transactionRef, status: "PENDING", paidAt: new Date() };
    db.payments.set(payment.paymentId, payment);
    return payment;
  };
  repo.settlePendingPayment = async (paymentId, outcome) => {
    const payment = db.payments.get(paymentId);
    if (!payment) return null;
    if (payment.status === "PENDING") {
      payment.status = outcome === "SUCCESS" ? "SUCCESS" : "FAILED";
      if (outcome === "SUCCESS") payment.paidAt = new Date();
    }
    return payment;
  };
}

function fakePaymentFlow() {
  repo.findInstallmentForPayment = async (id) => {
    const inst = db.installments.get(id);
    if (!inst) return null;
    return { ...inst, payment: inst.paymentId ? db.payments.get(inst.paymentId) || null : null };
  };
  repo.createPendingInstallmentPayment = async ({ enrollmentId, installmentId, amount, paymentMethod, transactionRef }) => {
    calls.createPending += 1;
    const inst = db.installments.get(installmentId);
    if (!inst || inst.status === "PAID" || inst.paymentId !== null) {
      throw new ConflictError("A payment for this installment is already in progress or has been completed");
    }
    const payment = {
      paymentId: db.nextPaymentId++, enrollmentId, amount, paymentMethod, transactionRef,
      status: "PENDING", paidAt: new Date(),
    };
    db.payments.set(payment.paymentId, payment);
    inst.paymentId = payment.paymentId;
    return payment;
  };
  repo.releaseInstallment = async (installmentId) => {
    const inst = db.installments.get(installmentId);
    if (inst && inst.status !== "PAID") inst.paymentId = null;
  };
  repo.settlePendingPayment = async (paymentId, outcome) => {
    const payment = db.payments.get(paymentId);
    if (!payment) return null;
    if (payment.status === "PENDING") {
      payment.status = outcome === "SUCCESS" ? "SUCCESS" : "FAILED";
      if (outcome === "SUCCESS") payment.paidAt = new Date();
      for (const inst of db.installments.values()) {
        if (inst.paymentId === paymentId && inst.status !== "PAID") {
          if (outcome === "SUCCESS") inst.status = "PAID";
          else inst.paymentId = null;
        }
      }
    }
    return payment;
  };
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                         */
/* ------------------------------------------------------------------ */

let server;
let base;

const tokenFor = (payload) => createToken(payload, process.env.JWT_ACCESS_SECRET);
const adminToken = () => tokenFor({ userId: 1, email: "a@x.com", role: "ADMIN" });
const studentToken = (studentId) =>
  tokenFor({ userId: 100 + studentId, email: `s${studentId}@x.com`, role: "STUDENT", studentId });

function request(method, path, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      base + path,
      {
        method,
        headers: {
          ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let json = null;
          try { json = JSON.parse(raw); } catch { /* html or empty */ }
          resolve({ status: res.statusCode, json, raw, headers: res.headers });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/* ------------------------------------------------------------------ */
/* Runner                                                               */
/* ------------------------------------------------------------------ */

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed += 1;
    // console.error is muted while the suite runs, so report failures on stderr directly
    process.stderr.write(`  ❌ ${name}\n     ${(err.stack || err.message).split("\n").slice(0, 4).join("\n     ")}\n`);
  }
}

async function main() {
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  const origWarn = console.warn;
  const origError = console.error;
  console.warn = () => {};
  console.error = () => {};
  const restoreConsole = () => { console.warn = origWarn; console.error = origError; };

  try {
    console.log("\n=== Admin: methods, summary, batch summary ===");

    await test("admin endpoints require authentication", async () => {
      for (const p of ["/api/payments/methods", "/api/payments/summary", "/api/payments/batch-summary", "/api/payments/overdue"]) {
        assert.strictEqual((await request("GET", p)).status, 401, p);
      }
    });

    await test("students cannot read admin payment endpoints", async () => {
      for (const p of ["/api/payments/methods", "/api/payments/summary", "/api/payments/batch-summary", "/api/payments/overdue"]) {
        assert.strictEqual((await request("GET", p, { token: studentToken(7) })).status, 403, p);
      }
    });

    await test("GET /methods merges standard + recorded methods case-insensitively (and is not read as /:id)", async () => {
      repo.findPaymentMethodGroups = async () => [
        { paymentMethod: "card", _count: { _all: 3 } },
        { paymentMethod: "Bank Transfer", _count: { _all: 2 } },
        { paymentMethod: "  ", _count: { _all: 9 } },
        { paymentMethod: "Mobile Wallet", _count: { _all: 4 } },
      ];
      const res = await request("GET", "/api/payments/methods", { token: adminToken() });
      assert.strictEqual(res.status, 200);
      const byLabel = Object.fromEntries(res.json.data.map((m) => [m.label, m]));
      assert.deepStrictEqual(Object.keys(byLabel).sort(), ["Bank Transfer", "Card", "Cash", "Cheque", "Mobile Wallet", "Online"]);
      assert.strictEqual(byLabel["Card"].count, 3);           // "card" merged into "Card"
      assert.strictEqual(byLabel["Bank Transfer"].count, 2);
      assert.strictEqual(byLabel["Cash"].count, 0);
      assert.strictEqual(byLabel["Mobile Wallet"].isStandard, false);
      assert.deepStrictEqual(res.json.data.map((m) => m.label), [...res.json.data.map((m) => m.label)].sort((a, b) => a.localeCompare(b)));
    });

    await test("GET /summary passes course/batch ids and totals decimals", async () => {
      let seen;
      repo.getFinancialSnapshot = async (args) => {
        seen = args;
        return {
          overdue: { _sum: { amountDue: "3000.50" }, _count: { _all: 2 } },
          upcoming: { _sum: { amountDue: "9000" }, _count: { _all: 6 } },
          collected: { _sum: { amount: "45000.25" }, _count: { _all: 3 } },
        };
      };
      const res = await request("GET", "/api/payments/summary?courseId=2&batchId=5", { token: adminToken() });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(seen.courseId, 2);
      assert.strictEqual(seen.batchId, 5);
      assert.deepStrictEqual(res.json.data.overdue, { amount: 3000.5, count: 2 });
      assert.deepStrictEqual(res.json.data.upcoming, { amount: 9000, count: 6 });
      assert.deepStrictEqual(res.json.data.collected, { amount: 45000.25, count: 3 });
      assert.deepStrictEqual(res.json.data.scope, { courseId: 2, batchId: 5 });
    });

    await test("GET /summary: no filters → whole institution; empty sums → zeros; blank ids ignored", async () => {
      let seen;
      repo.getFinancialSnapshot = async (args) => {
        seen = args;
        return {
          overdue: { _sum: { amountDue: null }, _count: { _all: 0 } },
          upcoming: { _sum: { amountDue: null }, _count: { _all: 0 } },
          collected: { _sum: { amount: null }, _count: { _all: 0 } },
        };
      };
      const res = await request("GET", "/api/payments/summary?courseId=&batchId=", { token: adminToken() });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(seen.courseId, undefined);
      assert.strictEqual(seen.batchId, undefined);
      assert.deepStrictEqual(res.json.data.collected, { amount: 0, count: 0 });
    });

    await test("GET /summary rejects bad ids", async () => {
      for (const q of ["courseId=abc", "batchId=-1", "courseId=0", "courseId=1&courseId=2"]) {
        const res = await request("GET", `/api/payments/summary?${q}`, { token: adminToken() });
        assert.strictEqual(res.status, 400, q);
        assert.strictEqual(res.json.success, false);
      }
    });

    await test("GET /batch-summary totals per batch (overdue rule, paid excluded, students overdue)", async () => {
      let seen;
      const past = new Date(Date.now() - 5 * 86400000);
      const future = new Date(Date.now() + 5 * 86400000);
      repo.findBatchFinancialRows = async (args) => {
        seen = args;
        return [
          {
            batchId: 5, batchName: "Batch A", batchType: "CORE_THEORY", status: "ACTIVE", courseId: 2,
            course: { courseName: "Theory Prep" },
            enrollments: [
              {
                enrollmentId: 1,
                payments: [
                  { amount: "1000.10", status: "SUCCESS", discountAmount: "100" },
                  { amount: "500", status: "PENDING", discountAmount: null },
                  { amount: "700", status: "FAILED", discountAmount: null },
                  { amount: "2000", status: "SUCCESS", discountAmount: null },
                ],
                paymentInstallments: [
                  { amountDue: "1000", status: "PAID", dueDate: past },
                  { amountDue: "1500", status: "UNPAID", dueDate: past },     // overdue by date
                  { amountDue: "2500", status: "OVERDUE", dueDate: future },  // overdue by flag
                  { amountDue: "4000", status: "UNPAID", dueDate: future },   // upcoming
                ],
              },
              {
                enrollmentId: 2,
                payments: [],
                paymentInstallments: [{ amountDue: "800", status: "UNPAID", dueDate: future }],
              },
            ],
          },
          { batchId: 6, batchName: "Batch B", batchType: null, status: "ACTIVE", courseId: 2, course: null, enrollments: [] },
        ];
      };
      const res = await request("GET", "/api/payments/batch-summary?courseId=2&startDate=2026-09-01&endDate=2026-09-30", { token: adminToken() });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(seen.courseId, 2);
      assert.ok(seen.startDate instanceof Date && seen.endDate instanceof Date);
      const [a, b] = res.json.data;
      assert.strictEqual(a.enrolledStudents, 2);
      assert.strictEqual(a.collectedAmount, 3000.1);
      assert.strictEqual(a.successfulPayments, 2);
      assert.strictEqual(a.pendingPayments, 1);
      assert.strictEqual(a.failedPayments, 1);
      assert.strictEqual(a.discountAmount, 100);
      assert.strictEqual(a.overdueAmount, 4000);
      assert.strictEqual(a.overdueCount, 2);
      assert.strictEqual(a.studentsOverdue, 1);
      assert.strictEqual(a.upcomingAmount, 4800);
      assert.strictEqual(a.upcomingCount, 2);
      assert.strictEqual(a.courseName, "Theory Prep");
      assert.strictEqual(b.enrolledStudents, 0);
      assert.strictEqual(b.collectedAmount, 0);
      assert.strictEqual(b.courseName, null);
      assert.strictEqual(res.json.meta.courseId, 2);
      assert.ok(res.json.meta.asOf);
    });

    await test("GET /batch-summary validates dates", async () => {
      const res = await request("GET", "/api/payments/batch-summary?startDate=nope", { token: adminToken() });
      assert.strictEqual(res.status, 400);
    });

    console.log("\n=== Admin: overdue installments ===");

    await test("GET /overdue: filters, sorts, paginates and formats each row (days overdue, student, batch, course)", async () => {
      let listArgs, totalsWhere;
      const dueDate = new Date(Date.now() - 3 * 86400000); // exactly 3 days overdue, safe under floor()
      const row = {
        installmentId: 42, installmentNo: 2, amountDue: "15000.00", dueDate, status: "OVERDUE",
        enrollment: {
          enrollmentId: 9, studentId: 3,
          student: { studentCode: "STU-3", user: { fullName: "Ann Doe", email: "ann@x.com", phone: "0771234567" } },
          batch: { batchId: 5, batchName: "Batch A", course: { courseId: 2, courseName: "Theory Prep" } },
        },
      };
      repo.findAndCountOverdueInstallments = async (args) => {
        listArgs = args;
        return { installments: [row], total: 1 };
      };
      repo.getOverdueTotals = async (where) => {
        totalsWhere = where;
        return { totalAmount: 15000, totalInstallments: 1, studentsAffected: 1 };
      };

      const res = await request(
        "GET",
        "/api/payments/overdue?courseId=2&batchId=5&search=ann&page=1&limit=10&sortBy=amountDue&sortOrder=desc",
        { token: adminToken() }
      );
      assert.strictEqual(res.status, 200);

      // The same `where` must reach both queries, scoped by course/batch/search
      assert.deepStrictEqual(listArgs.where, totalsWhere);
      assert.strictEqual(listArgs.where.enrollment.batchId, 5);
      assert.strictEqual(listArgs.where.enrollment.batch.courseId, 2);
      assert.ok(listArgs.where.enrollment.student.OR.some((c) => c.studentCode?.contains === "ann"));
      assert.deepStrictEqual(listArgs.orderBy, { amountDue: "desc" });
      assert.strictEqual(listArgs.skip, 0);
      assert.strictEqual(listArgs.take, 10);

      const [formatted] = res.json.data;
      assert.strictEqual(formatted.installmentId, 42);
      assert.strictEqual(formatted.amountDue, 15000);
      assert.strictEqual(formatted.daysOverdue, 3);
      assert.strictEqual(formatted.studentName, "Ann Doe");
      assert.strictEqual(formatted.studentCode, "STU-3");
      assert.strictEqual(formatted.batchName, "Batch A");
      assert.strictEqual(formatted.courseName, "Theory Prep");
      assert.deepStrictEqual(res.json.summary, {
        asOf: res.json.summary.asOf,
        totalOverdueAmount: 15000,
        totalOverdueInstallments: 1,
        studentsAffected: 1,
      });
      assert.deepStrictEqual(res.json.pagination, { total: 1, page: 1, limit: 10, totalPages: 1 });
    });

    await test("GET /overdue: no filters → default sort (dueDate asc), default page/limit", async () => {
      let listArgs;
      repo.findAndCountOverdueInstallments = async (args) => {
        listArgs = args;
        return { installments: [], total: 0 };
      };
      repo.getOverdueTotals = async () => ({ totalAmount: 0, totalInstallments: 0, studentsAffected: 0 });

      const res = await request("GET", "/api/payments/overdue", { token: adminToken() });
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(listArgs.orderBy, { dueDate: "asc" });
      assert.strictEqual(listArgs.skip, 0);
      assert.strictEqual(listArgs.take, 20);
      assert.deepStrictEqual(listArgs.where, { OR: [{ status: "OVERDUE" }, { status: "UNPAID", dueDate: { lt: listArgs.where.OR[1].dueDate.lt } }] });
      assert.deepStrictEqual(res.json.data, []);
    });

    await test("GET /overdue rejects bad query params", async () => {
      for (const q of ["sortBy=studentName", "sortOrder=sideways", "page=0", "limit=abc", "courseId=-1"]) {
        const res = await request("GET", `/api/payments/overdue?${q}`, { token: adminToken() });
        assert.strictEqual(res.status, 400, q);
      }
    });

    await test("payment list rows now carry courseId and batchId", async () => {
      repo.findAndCountPayments = async () => ({
        total: 1,
        payments: [{
          paymentId: 1, enrollmentId: 9, amount: "1500.00", paymentMethod: "Card", transactionRef: "T1",
          status: "SUCCESS", paidAt: new Date(), discountOfferId: null, discountAmount: null,
          enrollment: {
            enrollmentId: 9, studentId: 3, batchId: 5,
            student: { studentCode: "STU-3", user: { fullName: "Ann", email: "ann@x.com" } },
            batch: { batchName: "Batch A", courseId: 2, course: { courseName: "Theory Prep" } },
          },
        }],
      });
      const res = await request("GET", "/api/payments?batchId=5&courseId=2", { token: adminToken() });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.json.data[0].enrollment.batchId, 5);
      assert.strictEqual(res.json.data[0].enrollment.courseId, 2);
      assert.strictEqual(res.json.data[0].amount, 1500);
    });

    console.log("\n=== Card payment is switched off ===");
    await test("students cannot start a card payment any more (bank slips only)", async () => {
      const t = createToken({ userId: 70, role: "STUDENT", studentId: 7 });
      assert.strictEqual((await request("POST", "/api/students/7/installments/1/pay", { token: t })).status, 404);
      assert.strictEqual((await request("POST", "/api/students/7/enrollments/1/pay", { token: t })).status, 404);
    });

    delete process.env.PAYMENT_GATEWAY;
  } finally {
    restoreConsole();
    await new Promise((r) => server.close(r));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error("Test runner crashed:", err);
  process.exit(1);
});
