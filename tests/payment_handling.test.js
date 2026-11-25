/**
 * Payment handling tests (admin lists / summaries + student installment payment).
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
const { getGateway } = require("../src/services/paymentGateway.service");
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

    console.log("\n=== Student: pay an installment ===");
    const payPath = (studentId, installmentId) => `/api/students/${studentId}/installments/${installmentId}/pay`;

    await test("requires a signed-in student (401 anonymous, 403 admin)", async () => {
      assert.strictEqual((await request("POST", payPath(7, 1))).status, 401);
      assert.strictEqual((await request("POST", payPath(7, 1), { token: adminToken() })).status, 403);
    });

    await test("a student cannot pay through another student's URL", async () => {
      const res = await request("POST", payPath(8, 1), { token: studentToken(7) });
      assert.strictEqual(res.status, 403);
    });

    await test("no gateway configured → 501 and NOTHING is written", async () => {
      resetDb(); fakePaymentFlow();
      addInstallment(1, { studentId: 7 });
      delete process.env.PAYMENT_GATEWAY;
      const res = await request("POST", payPath(7, 1), { token: studentToken(7) });
      assert.strictEqual(res.status, 501);
      assert.strictEqual(res.json.success, false);
      assert.match(res.json.message, /not enabled yet/i);
      assert.strictEqual(calls.createPending, 0);
      assert.strictEqual(db.payments.size, 0);
      assert.strictEqual(db.installments.get(1).status, "UNPAID");
    });

    await test("unknown gateway name is treated as not configured", async () => {
      resetDb(); fakePaymentFlow(); addInstallment(1, { studentId: 7 });
      process.env.PAYMENT_GATEWAY = "does-not-exist";
      assert.strictEqual((await request("POST", payPath(7, 1), { token: studentToken(7) })).status, 501);
      delete process.env.PAYMENT_GATEWAY;
    });

    await test("sandbox is refused in production", async () => {
      resetDb(); fakePaymentFlow(); addInstallment(1, { studentId: 7 });
      process.env.PAYMENT_GATEWAY = "sandbox";
      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      const res = await request("POST", payPath(7, 1), { token: studentToken(7) });
      process.env.NODE_ENV = prevEnv;
      delete process.env.PAYMENT_GATEWAY;
      assert.strictEqual(res.status, 501);
      assert.strictEqual(db.payments.size, 0);
    });

    process.env.PAYMENT_GATEWAY = "sandbox";

    await test("sandbox: pays the installment, amount comes from the installment (not the request)", async () => {
      resetDb(); fakePaymentFlow();
      addInstallment(1, { studentId: 7, amountDue: "15000.00" });
      const res = await request("POST", payPath(7, 1), { token: studentToken(7), body: { amount: 1, status: "SUCCESS" } });
      assert.strictEqual(res.status, 201, res.raw);
      assert.strictEqual(res.json.success, true);
      assert.strictEqual(res.json.data.completed, true);
      assert.strictEqual(res.json.data.status, "SUCCESS");
      assert.strictEqual(res.json.data.amount, 15000);
      assert.strictEqual(res.json.data.checkoutUrl, undefined);
      assert.match(res.json.message, /sandbox/i);
      const payment = db.payments.get(res.json.data.paymentId);
      assert.strictEqual(payment.status, "SUCCESS");
      assert.strictEqual(payment.amount, 15000);
      assert.strictEqual(payment.paymentMethod, "Online");
      assert.match(payment.transactionRef, /^ONL-[0-9A-Z]+-[0-9A-F]{8}$/);
      assert.strictEqual(payment.enrollmentId, 501);
      assert.strictEqual(db.installments.get(1).status, "PAID");
      assert.strictEqual(db.installments.get(1).paymentId, payment.paymentId);
    });

    await test("paying an already-paid installment → 409", async () => {
      const res = await request("POST", payPath(7, 1), { token: studentToken(7) });
      assert.strictEqual(res.status, 409);
      assert.match(res.json.message, /already been paid/i);
      assert.strictEqual(db.payments.size, 1);
    });

    await test("someone else's installment and a missing installment both look like 404", async () => {
      resetDb(); fakePaymentFlow();
      addInstallment(2, { studentId: 8 });
      const other = await request("POST", payPath(7, 2), { token: studentToken(7) });
      const missing = await request("POST", payPath(7, 999), { token: studentToken(7) });
      assert.strictEqual(other.status, 404);
      assert.strictEqual(missing.status, 404);
      assert.strictEqual(other.json.message, missing.json.message);
      assert.strictEqual(db.installments.get(2).status, "UNPAID");
      assert.strictEqual(db.payments.size, 0);
    });

    await test("bad ids → 400", async () => {
      assert.strictEqual((await request("POST", payPath(7, "abc"), { token: studentToken(7) })).status, 400);
      assert.strictEqual((await request("POST", payPath(7, 0), { token: studentToken(7) })).status, 400);
    });

    await test("a fresh pending payment blocks a second attempt (409)", async () => {
      resetDb(); fakePaymentFlow();
      addInstallment(1, { studentId: 7, paymentId: 900 });
      db.payments.set(900, { paymentId: 900, status: "PENDING", paymentMethod: "Online", paidAt: new Date(), amount: 15000 });
      const res = await request("POST", payPath(7, 1), { token: studentToken(7) });
      assert.strictEqual(res.status, 409);
      assert.match(res.json.message, /in progress/i);
      assert.strictEqual(calls.createPending, 0);
    });

    await test("an abandoned pending payment (older than 15 min) is closed and replaced", async () => {
      resetDb(); fakePaymentFlow();
      addInstallment(1, { studentId: 7, paymentId: 900 });
      db.payments.set(900, { paymentId: 900, status: "PENDING", paymentMethod: "Online", paidAt: new Date(Date.now() - 20 * 60 * 1000), amount: 15000 });
      const res = await request("POST", payPath(7, 1), { token: studentToken(7) });
      assert.strictEqual(res.status, 201, res.raw);
      assert.strictEqual(db.payments.get(900).status, "FAILED");
      assert.strictEqual(db.installments.get(1).status, "PAID");
      assert.notStrictEqual(db.installments.get(1).paymentId, 900);
    });

    await test("a leftover FAILED payment does not block a new attempt", async () => {
      resetDb(); fakePaymentFlow();
      addInstallment(1, { studentId: 7, paymentId: 901 });
      db.payments.set(901, { paymentId: 901, status: "FAILED", paidAt: new Date(), amount: 15000 });
      const res = await request("POST", payPath(7, 1), { token: studentToken(7) });
      assert.strictEqual(res.status, 201, res.raw);
      assert.strictEqual(db.installments.get(1).status, "PAID");
    });

    await test("two simultaneous attempts: exactly one wins, no orphan payment", async () => {
      resetDb(); fakePaymentFlow();
      addInstallment(1, { studentId: 7 });
      const gw = getGateway();
      const original = gw.createCheckout;
      gw.createCheckout = async () => ({ checkoutUrl: "https://pay.example.com/c/1" }); // stays PENDING
      const [a, b] = await Promise.all([
        request("POST", payPath(7, 1), { token: studentToken(7) }),
        request("POST", payPath(7, 1), { token: studentToken(7) }),
      ]);
      gw.createCheckout = original;
      assert.deepStrictEqual([a.status, b.status].sort(), [201, 409]);
      assert.strictEqual(db.payments.size, 1);
    });

    await test("hosted checkout: payment stays PENDING until settled; settling is idempotent", async () => {
      resetDb(); fakePaymentFlow();
      addInstallment(1, { studentId: 7 });
      const gw = getGateway();
      const original = gw.createCheckout;
      gw.createCheckout = async () => ({ checkoutUrl: "https://pay.example.com/c/abc" });
      const res = await request("POST", payPath(7, 1), { token: studentToken(7) });
      gw.createCheckout = original;
      assert.strictEqual(res.status, 201);
      assert.strictEqual(res.json.data.completed, false);
      assert.strictEqual(res.json.data.status, "PENDING");
      assert.strictEqual(res.json.data.checkoutUrl, "https://pay.example.com/c/abc");
      assert.strictEqual(db.installments.get(1).status, "UNPAID");

      const id = res.json.data.paymentId;
      await paymentService.settlePayment(id, "SUCCESS");
      await paymentService.settlePayment(id, "SUCCESS");       // provider retry
      await paymentService.settlePayment(id, "FAILED");        // late contradictory event is ignored
      assert.strictEqual(db.payments.get(id).status, "SUCCESS");
      assert.strictEqual(db.installments.get(1).status, "PAID");
      await assert.rejects(() => paymentService.settlePayment(424242, "SUCCESS"), /not found/i);
      await assert.rejects(() => paymentService.settlePayment(id, "MAYBE"), /SUCCESS or FAILED/);
    });

    await test("gateway error → 502, payment marked FAILED, installment released for retry", async () => {
      resetDb(); fakePaymentFlow();
      addInstallment(1, { studentId: 7 });
      const gw = getGateway();
      const original = gw.createCheckout;
      gw.createCheckout = async () => { throw new Error("provider down"); };
      const res = await request("POST", payPath(7, 1), { token: studentToken(7) });
      gw.createCheckout = original;
      assert.strictEqual(res.status, 502);
      assert.doesNotMatch(res.raw, /provider down/); // internal detail is not leaked
      const [payment] = [...db.payments.values()];
      assert.strictEqual(payment.status, "FAILED");
      assert.strictEqual(db.installments.get(1).status, "UNPAID");
      assert.strictEqual(db.installments.get(1).paymentId, null);
      // and a retry now succeeds
      assert.strictEqual((await request("POST", payPath(7, 1), { token: studentToken(7) })).status, 201);
    });

    await test("gateway declines → 400 and the installment stays payable", async () => {
      resetDb(); fakePaymentFlow();
      addInstallment(1, { studentId: 7 });
      const gw = getGateway();
      const original = gw.createCheckout;
      gw.createCheckout = async () => ({ settled: "FAILED" });
      const res = await request("POST", payPath(7, 1), { token: studentToken(7) });
      gw.createCheckout = original;
      assert.strictEqual(res.status, 400);
      assert.match(res.json.message, /declined/i);
      assert.strictEqual(db.installments.get(1).status, "UNPAID");
      assert.strictEqual(db.installments.get(1).paymentId, null);
    });

    await test("unexpected gateway answer → 502 and released", async () => {
      resetDb(); fakePaymentFlow();
      addInstallment(1, { studentId: 7 });
      const gw = getGateway();
      const original = gw.createCheckout;
      gw.createCheckout = async () => ({ weird: true });
      const res = await request("POST", payPath(7, 1), { token: studentToken(7) });
      gw.createCheckout = original;
      assert.strictEqual(res.status, 502);
      assert.strictEqual(db.installments.get(1).paymentId, null);
    });

    await test("OVERDUE installments can be paid too", async () => {
      resetDb(); fakePaymentFlow();
      addInstallment(1, { studentId: 7, status: "OVERDUE" });
      const res = await request("POST", payPath(7, 1), { token: studentToken(7) });
      assert.strictEqual(res.status, 201);
      assert.strictEqual(db.installments.get(1).status, "PAID");
    });

    await test("the service refuses a caller who is not the student (defence in depth)", async () => {
      resetDb(); fakePaymentFlow(); addInstallment(1, { studentId: 7 });
      await assert.rejects(
        () => paymentService.initiateInstallmentPayment({ studentId: 7, installmentId: 1, requestingUser: { role: "ADMIN", userId: 1 } }),
        (e) => e.statusCode === 403
      );
      await assert.rejects(
        () => paymentService.initiateInstallmentPayment({ studentId: 7, installmentId: 1, requestingUser: { role: "STUDENT", studentId: 8 } }),
        (e) => e.statusCode === 403
      );
    });


    console.log("\n=== Student: pay the remaining course fee (no installment plan) ===");
    const feePath = (studentId, enrollmentId) => `/api/students/${studentId}/enrollments/${enrollmentId}/pay`;

    await test("fee: requires a signed-in student (401 anonymous, 403 admin, 403 via another student's URL)", async () => {
      assert.strictEqual((await request("POST", feePath(7, 1))).status, 401);
      assert.strictEqual((await request("POST", feePath(7, 1), { token: adminToken() })).status, 403);
      assert.strictEqual((await request("POST", feePath(8, 1), { token: studentToken(7) })).status, 403);
    });

    await test("fee: no gateway configured -> 501 and nothing is written", async () => {
      resetDb(); fakeEnrollmentFlow();
      addEnrollment(1, { studentId: 7 });
      delete process.env.PAYMENT_GATEWAY;
      const res = await request("POST", feePath(7, 1), { token: studentToken(7) });
      assert.strictEqual(res.status, 501);
      assert.match(res.json.message, /not enabled yet/i);
      assert.strictEqual(calls.createPendingEnrollment, 0);
      assert.strictEqual(db.payments.size, 0);
      process.env.PAYMENT_GATEWAY = "sandbox";
    });

    await test("fee: sandbox pays the whole fee when nothing has been paid (Rs 25,000 case)", async () => {
      resetDb(); fakeEnrollmentFlow();
      addEnrollment(1, { studentId: 7, price: "25000.00" });
      const res = await request("POST", feePath(7, 1), { token: studentToken(7), body: { amount: 1 } });
      assert.strictEqual(res.status, 201, res.raw);
      assert.strictEqual(res.json.data.amount, 25000);              // never taken from the request
      assert.strictEqual(res.json.data.completed, true);
      assert.strictEqual(res.json.data.enrollmentId, 1);
      const payment = db.payments.get(res.json.data.paymentId);
      assert.strictEqual(payment.status, "SUCCESS");
      assert.strictEqual(payment.paymentMethod, "Online");
      assert.strictEqual(payment.enrollmentId, 1);
    });

    await test("fee: only the unpaid balance is charged (failed / pending payments do not count as paid)", async () => {
      resetDb(); fakeEnrollmentFlow();
      addEnrollment(1, {
        studentId: 7, price: "25000.00",
        payments: [
          { paymentId: 1, amount: "10000.00", status: "SUCCESS" },
          { paymentId: 2, amount: "5000.00", status: "FAILED" },
          { paymentId: 3, amount: "7000.00", status: "PENDING", paymentMethod: "Online", paidAt: new Date(Date.now() - 60 * 60 * 1000) }, // abandoned
        ],
      });
      const res = await request("POST", feePath(7, 1), { token: studentToken(7) });
      assert.strictEqual(res.status, 201, res.raw);
      assert.strictEqual(res.json.data.amount, 15000);
      assert.strictEqual(db.payments.get(3).status, "FAILED");       // the abandoned attempt was closed
    });

    await test("fee: already paid in full -> 409", async () => {
      resetDb(); fakeEnrollmentFlow();
      addEnrollment(1, { studentId: 7, price: "25000.00", payments: [{ paymentId: 1, amount: "25000.00", status: "SUCCESS" }] });
      const res = await request("POST", feePath(7, 1), { token: studentToken(7) });
      assert.strictEqual(res.status, 409);
      assert.match(res.json.message, /paid in full/i);
      assert.strictEqual(calls.createPendingEnrollment, 0);
    });

    await test("fee: a course WITH an installment plan must be paid by installment -> 409", async () => {
      resetDb(); fakeEnrollmentFlow();
      addEnrollment(1, { studentId: 7, installments: 3 });
      const res = await request("POST", feePath(7, 1), { token: studentToken(7) });
      assert.strictEqual(res.status, 409);
      assert.match(res.json.message, /installment plan/i);
      assert.strictEqual(calls.createPendingEnrollment, 0);
    });

    await test("fee: someone else's enrollment and a missing one both look like 404", async () => {
      resetDb(); fakeEnrollmentFlow();
      addEnrollment(2, { studentId: 8 });
      const other = await request("POST", feePath(7, 2), { token: studentToken(7) });
      const missing = await request("POST", feePath(7, 999), { token: studentToken(7) });
      assert.strictEqual(other.status, 404);
      assert.strictEqual(missing.status, 404);
      assert.strictEqual(other.json.message, missing.json.message);
      assert.strictEqual(db.payments.size, 0);
    });

    await test("fee: bad ids -> 400; a course with no fee -> 400", async () => {
      resetDb(); fakeEnrollmentFlow();
      addEnrollment(1, { studentId: 7, price: "0.00" });
      assert.strictEqual((await request("POST", feePath(7, "abc"), { token: studentToken(7) })).status, 400);
      assert.strictEqual((await request("POST", feePath(7, 0), { token: studentToken(7) })).status, 400);
      const res = await request("POST", feePath(7, 1), { token: studentToken(7) });
      assert.strictEqual(res.status, 400);
      assert.match(res.json.message, /no fee/i);
    });

    await test("fee: a recent pending payment blocks a second attempt (409)", async () => {
      resetDb(); fakeEnrollmentFlow();
      addEnrollment(1, { studentId: 7, payments: [{ paymentId: 5, amount: "25000.00", status: "PENDING", paymentMethod: "Online", paidAt: new Date() }] });
      const res = await request("POST", feePath(7, 1), { token: studentToken(7) });
      assert.strictEqual(res.status, 409);
      assert.match(res.json.message, /in progress/i);
      assert.strictEqual(calls.createPendingEnrollment, 0);
    });

    await test("fee: two simultaneous clicks -> exactly one payment is created", async () => {
      resetDb(); fakeEnrollmentFlow();
      addEnrollment(1, { studentId: 7 });
      const gw = getGateway();
      const original = gw.createCheckout;
      gw.createCheckout = async () => ({ checkoutUrl: "https://pay.example.com/c/1" }); // stays PENDING
      const [a, b] = await Promise.all([
        request("POST", feePath(7, 1), { token: studentToken(7) }),
        request("POST", feePath(7, 1), { token: studentToken(7) }),
      ]);
      gw.createCheckout = original;
      assert.deepStrictEqual([a.status, b.status].sort(), [201, 409]);
      assert.strictEqual(db.payments.size, 1);
    });

    await test("fee: hosted checkout stays PENDING until settled, then the balance counts as paid", async () => {
      resetDb(); fakeEnrollmentFlow();
      addEnrollment(1, { studentId: 7 });
      const gw = getGateway();
      const original = gw.createCheckout;
      gw.createCheckout = async () => ({ checkoutUrl: "https://pay.example.com/c/abc" });
      const res = await request("POST", feePath(7, 1), { token: studentToken(7) });
      gw.createCheckout = original;
      assert.strictEqual(res.status, 201);
      assert.strictEqual(res.json.data.status, "PENDING");
      assert.strictEqual(res.json.data.checkoutUrl, "https://pay.example.com/c/abc");
      await paymentService.settlePayment(res.json.data.paymentId, "SUCCESS");
      assert.strictEqual(db.payments.get(res.json.data.paymentId).status, "SUCCESS");
      assert.strictEqual((await request("POST", feePath(7, 1), { token: studentToken(7) })).status, 409); // now fully paid
    });

    await test("fee: gateway error -> 502, payment closed as FAILED, retry works", async () => {
      resetDb(); fakeEnrollmentFlow();
      addEnrollment(1, { studentId: 7 });
      const gw = getGateway();
      const original = gw.createCheckout;
      gw.createCheckout = async () => { throw new Error("provider down"); };
      const res = await request("POST", feePath(7, 1), { token: studentToken(7) });
      gw.createCheckout = original;
      assert.strictEqual(res.status, 502);
      assert.doesNotMatch(res.raw, /provider down/);
      assert.strictEqual([...db.payments.values()][0].status, "FAILED");
      assert.strictEqual((await request("POST", feePath(7, 1), { token: studentToken(7) })).status, 201);
    });

    await test("fee: the service refuses callers who are not that student (defence in depth)", async () => {
      resetDb(); fakeEnrollmentFlow(); addEnrollment(1, { studentId: 7 });
      await assert.rejects(
        () => paymentService.initiateEnrollmentPayment({ studentId: 7, enrollmentId: 1, requestingUser: { role: "ADMIN", userId: 1 } }),
        (e) => e.statusCode === 403
      );
      await assert.rejects(
        () => paymentService.initiateEnrollmentPayment({ studentId: 7, enrollmentId: 1, requestingUser: { role: "STUDENT", studentId: 8 } }),
        (e) => e.statusCode === 403
      );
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
