/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Payment extensions: an admin gives an unpaid installment a later deadline, or
 * reopens the LMS for a student locked by overdue installments.
 *
 * This suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon.
 *
 * Run: node tests/installment_extension.test.js
 */

const assert = require("assert");

// Prevent src/config/db.js from instantiating pg.Pool or connecting anywhere
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = { id: dbModulePath, filename: dbModulePath, loaded: true, exports: {} };

const paymentRepository = require("../src/repositories/payment.repository");
const paymentService = require("../src/services/payment.service");
const paymentAccessService = require("../src/services/paymentAccess.service");

const proto = Object.getPrototypeOf(paymentRepository);
const originals = {};
for (const name of Object.getOwnPropertyNames(proto)) {
  if (name !== "constructor" && typeof proto[name] === "function") originals[name] = proto[name];
}

function restoreStubs() {
  for (const [name, fn] of Object.entries(originals)) paymentRepository[name] = fn;
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  restoreStubs();
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed++;
    console.log(`  ❌ ${name}\n     ${error.message}`);
  }
}

async function expectStatus(promise, statusCode, messagePart) {
  let caught = null;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `expected an error with status ${statusCode}`);
  assert.strictEqual(caught.statusCode, statusCode, `status: ${caught.message}`);
  if (messagePart) assert.ok(caught.message.includes(messagePart), `message: ${caught.message}`);
}

const DAY = 864e5;
const ago = (days) => new Date(Date.now() - days * DAY);
const ahead = (days) => new Date(Date.now() + days * DAY);

function makeInstallment(overrides = {}) {
  return {
    installmentId: 11,
    installmentNo: 1,
    enrollmentId: 4,
    amountDue: 15000,
    status: "UNPAID",
    dueDate: ago(3),
    originalDueDate: null,
    extendedAt: null,
    extensionNote: null,
    enrollment: { enrollmentId: 4, studentId: 9, batch: { course: { courseName: "Practical Training" } } },
    ...overrides,
  };
}

/** Fake the repository's write: remember what it was asked to change */
function stubExtend(initial) {
  const calls = [];
  let current = initial;
  paymentRepository.findInstallmentForExtension = async () => current;
  paymentRepository.extendInstallments = async (installments, change) => {
    calls.push({ installments, change });
    current = {
      ...current,
      dueDate: change.dueDate,
      originalDueDate: current.originalDueDate ?? current.dueDate,
      extendedAt: change.now,
      extensionNote: change.note,
    };
    return installments.length;
  };
  return calls;
}

async function run() {
  console.log("\n" + "=".repeat(80));
  console.log("INSTALLMENT EXTENSION TESTS");
  console.log("=".repeat(80));

  // ── One installment ───────────────────────────────────────────────────────
  await test("extending moves the due date, keeps the original and records who and why", async () => {
    const original = ago(3);
    const calls = stubExtend(makeInstallment({ dueDate: original }));
    const result = await paymentService.extendInstallment(11, { dueDate: "2999-01-31", note: "  agreed by phone  " }, 77);

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].change.adminUserId, 77);
    assert.strictEqual(calls[0].change.note, "agreed by phone");
    // A calendar date means the end of that day in Sri Lanka (UTC+05:30)
    assert.strictEqual(calls[0].change.dueDate.toISOString(), "2999-01-31T18:29:59.999Z");
    assert.strictEqual(new Date(result.originalDueDate).getTime(), original.getTime());
    assert.strictEqual(result.extensionNote, "agreed by phone");
  });

  await test("a second extension keeps the very first due date as the original", async () => {
    const first = ago(10);
    const calls = stubExtend(makeInstallment({ dueDate: ahead(2), originalDueDate: first, extendedAt: ago(1) }));
    const result = await paymentService.extendInstallment(11, { dueDate: "2999-02-01" }, 1);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(new Date(result.originalDueDate).getTime(), first.getTime());
  });

  await test("a paid installment cannot be extended", async () => {
    stubExtend(makeInstallment({ status: "PAID" }));
    await expectStatus(paymentService.extendInstallment(11, { dueDate: "2999-01-31" }, 1), 409, "already paid");
  });

  await test("the new date must be in the future and later than the current one", async () => {
    stubExtend(makeInstallment({ dueDate: ahead(20) }));
    await expectStatus(paymentService.extendInstallment(11, { dueDate: "2000-01-01" }, 1), 400, "future");
    // In the future, but earlier than the due date it already has
    await expectStatus(
      paymentService.extendInstallment(11, { dueDate: ahead(5).toISOString() }, 1),
      400,
      "later than the current"
    );
  });

  await test("bad input is refused", async () => {
    stubExtend(makeInstallment());
    await expectStatus(paymentService.extendInstallment("abc", { days: 7 }, 1), 400, "Installment ID");
    await expectStatus(paymentService.extendInstallment(11, {}, 1), 400, "required");
    await expectStatus(paymentService.extendInstallment(11, { dueDate: "not a date" }, 1), 400, "Invalid due date");
    await expectStatus(paymentService.extendInstallment(11, { days: 0 }, 1), 400, "Days");
    await expectStatus(paymentService.extendInstallment(11, { days: 9999 }, 1), 400, "Days");
    await expectStatus(paymentService.extendInstallment(11, { days: 7, note: "x".repeat(501) }, 1), 400, "note");
  });

  await test("an unknown installment is a 404", async () => {
    paymentRepository.findInstallmentForExtension = async () => null;
    await expectStatus(paymentService.extendInstallment(404, { days: 7 }, 1), 404, "not found");
  });

  await test("days counts from today and ends at the end of that day in Sri Lanka", async () => {
    const calls = stubExtend(makeInstallment());
    await paymentService.extendInstallment(11, { days: 7 }, 1);
    const set = calls[0].change.dueDate;
    const msAhead = set.getTime() - Date.now();
    assert.ok(msAhead > 6 * DAY && msAhead < 8.01 * DAY, `7 days out, got ${msAhead / DAY}`);
    assert.ok(set.toISOString().endsWith("T18:29:59.999Z"), set.toISOString());
  });

  // ── Reopening a student ───────────────────────────────────────────────────
  await test("reopening extends every overdue installment of the student to one date", async () => {
    const overdue = [makeInstallment({ installmentId: 11, installmentNo: 1 }), makeInstallment({ installmentId: 12, installmentNo: 2, dueDate: ago(1) })];
    let asked;
    paymentRepository.findOverdueInstallmentsForStudent = async (studentId) => {
      asked = studentId;
      return overdue;
    };
    const calls = [];
    paymentRepository.extendInstallments = async (installments, change) => {
      calls.push({ installments, change });
      return installments.length;
    };

    const result = await paymentService.extendStudentOverdue(9, { days: 14, note: "called in" }, 5);
    assert.strictEqual(asked, 9);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].installments.length, 2);
    assert.strictEqual(calls[0].change.note, "called in");
    assert.strictEqual(calls[0].change.adminUserId, 5);
    assert.strictEqual(result.extendedCount, 2);
    assert.deepStrictEqual(result.installments.map((i) => i.installmentId), [11, 12]);
  });

  await test("reopening a student with nothing overdue is refused", async () => {
    paymentRepository.findOverdueInstallmentsForStudent = async () => [];
    await expectStatus(paymentService.extendStudentOverdue(9, { days: 7 }, 1), 409, "no overdue");
  });

  await test("reopening needs a future date and a valid student", async () => {
    paymentRepository.findOverdueInstallmentsForStudent = async () => [makeInstallment()];
    await expectStatus(paymentService.extendStudentOverdue(9, { dueDate: "2000-01-01" }, 1), 400, "future");
    await expectStatus(paymentService.extendStudentOverdue("x", { days: 7 }, 1), 400, "Student ID");
  });

  // ── What the student is told ──────────────────────────────────────────────
  await test("the student's extension notice never carries the admin's note", async () => {
    paymentRepository.findActiveExtensionsForStudent = async () => [
      {
        installmentId: 11,
        installmentNo: 1,
        dueDate: ahead(5),
        originalDueDate: ago(2),
        extensionNote: "secret internal note",
        enrollment: { batch: { course: { courseName: "Practical Training" } } },
      },
    ];
    const extensions = await paymentAccessService.listActiveExtensions(9);
    assert.strictEqual(extensions.length, 1);
    assert.strictEqual(extensions[0].courseName, "Practical Training");
    assert.ok(!("extensionNote" in extensions[0]));
    assert.ok(!JSON.stringify(extensions).includes("secret"));
  });

  await test("no student, no extensions", async () => {
    assert.deepStrictEqual(await paymentAccessService.listActiveExtensions(null), []);
  });

  restoreStubs();

  console.log("\n" + "=".repeat(80));
  console.log(`INSTALLMENT EXTENSION TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");

  if (failed > 0) process.exit(1);
  process.exit(0);
}

run().catch((error) => {
  console.error("Test runner crashed:", error);
  process.exit(1);
});
