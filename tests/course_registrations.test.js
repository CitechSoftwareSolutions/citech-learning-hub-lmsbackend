/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Website course registrations: the registration form, server-side pricing, the
 * bank-transfer email, and completing a registration once its bank slip is approved.
 *
 * This suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon.
 * ZERO calls to SMTP.
 */

const assert = require("assert");

// 1. Prevent src/config/db.js from instantiating pg.Pool or connecting anywhere
const dbModulePath = require.resolve("../src/config/db");
// No batch has a schedule label, so courses offer no schedule choice
require.cache[dbModulePath] = { id: dbModulePath, filename: dbModulePath, loaded: true, exports: { batch: { findMany: async () => [] } } };

// 2. Replace the email service so no SMTP transporter is created on import
const sent = [];
const emailModulePath = require.resolve("../src/services/email.service");
require.cache[emailModulePath] = {
  id: emailModulePath,
  filename: emailModulePath,
  loaded: true,
  exports: new Proxy(
    {},
    {
      get: (_target, name) => async (params) => {
        sent.push({ name, params });
        return { sent: true };
      },
    }
  ),
};

const repo = require("../src/repositories/courseRegistration.repository");
const coursePriceService = require("../src/services/coursePrice.service");
const studentService = require("../src/services/student.service");
const service = require("../src/services/courseRegistration.service");

const originals = {
  repo: { ...repo },
  price: { ...coursePriceService },
  student: { ...studentService },
};

function restoreStubs() {
  Object.assign(repo, originals.repo);
  Object.assign(coursePriceService, originals.price);
  Object.assign(studentService, originals.student);
  sent.length = 0;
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

const REF = "6f1c2b3a-1d2e-4f50-9a8b-7c6d5e4f3a21";

function makeCourse(overrides = {}) {
  return {
    courseId: 4,
    courseName: "Practical Course",
    status: "ACTIVE",
    isFree: false,
    currencyCode: "LKR",
    deliveryOptions: [
      { format: "ONLINE", mode: "GROUP", price: 15000 },
      { format: "ONLINE", mode: "INDIVIDUAL", price: 25000 },
    ],
    ...overrides,
  };
}

function makeReg(overrides = {}) {
  return {
    registrationId: 9,
    reference: REF,
    courseId: 4,
    format: "ONLINE",
    mode: "GROUP",
    firstName: "Jane",
    lastName: "Doe",
    email: "jane@example.com",
    phone: "0771234567",
    amount: 15000,
    currencyCode: "LKR",
    listPrice: 15000,
    offerPrice: null,
    courseOfferId: null,
    status: "PENDING",
    orderId: null,
    checkoutAt: null,
    paidAt: null,
    studentId: null,
    newAccount: false,
    needsAttention: null,
    course: makeCourse(),
    ...overrides,
  };
}

/** Stub the repository and pricing for a course priced at `price` */
function stubCourse(course = makeCourse(), price = 15000) {
  repo.findCourse = async () => course;
  repo.isEmailEnrolledInCourse = async () => false;
  repo.findPaidRegistration = async () => null;
  repo.findOpenRegistration = async () => null;
  coursePriceService.quoteForEnrollment = async () => ({
    price,
    fields: { listPrice: 15000, offerPrice: price < 15000 ? price : null, courseOfferId: price < 15000 ? 3 : null },
  });
}

const FORM = { courseId: "citech-4", feeKey: "ONLINE_GROUP", firstName: " Jane ", lastName: "Doe", email: "Jane@Example.com", phone: "+94 77 123 4567" };

async function run() {
  console.log("\n" + "=".repeat(80));
  console.log("COURSE REGISTRATION TESTS");
  console.log("=".repeat(80));

  await test("createRegistration validates the course id, option and form", async () => {
    stubCourse();
    await expectStatus(service.createRegistration({ ...FORM, courseId: "abc" }), 400, "courseId");
    await expectStatus(service.createRegistration({ ...FORM, feeKey: "ONLINE" }), 400, "mode of delivery");
    await expectStatus(service.createRegistration({ ...FORM, email: "nope" }), 400, "email");
    await expectStatus(service.createRegistration({ ...FORM, dob: "not a date" }), 400, "date of birth");
  });

  await test("createRegistration refuses inactive, free and unoffered options", async () => {
    stubCourse(makeCourse({ status: "DRAFT" }));
    await expectStatus(service.createRegistration(FORM), 404);
    stubCourse(makeCourse({ isFree: true }));
    await expectStatus(service.createRegistration(FORM), 400, "free course");
    stubCourse();
    await expectStatus(service.createRegistration({ ...FORM, feeKey: "PHYSICAL_GROUP" }), 400, "study option");
  });

  await test("createRegistration refuses someone already enrolled or already paid", async () => {
    stubCourse();
    repo.isEmailEnrolledInCourse = async () => true;
    await expectStatus(service.createRegistration(FORM), 409, "already enrolled");
    stubCourse();
    repo.findPaidRegistration = async () => ({ registrationId: 1 });
    await expectStatus(service.createRegistration(FORM), 409, "paid registration");
  });

  await test("createRegistration prices on the server and ignores a client amount", async () => {
    stubCourse(makeCourse(), 12000);
    let saved;
    repo.create = async (data) => (saved = makeReg(data));
    const reg = await service.createRegistration({ ...FORM, amount: 1 }, { websiteUserId: "web-7" });
    assert.strictEqual(saved.amount, 12000);
    assert.strictEqual(saved.offerPrice, 12000);
    assert.strictEqual(saved.courseOfferId, 3);
    assert.strictEqual(saved.email, "jane@example.com");
    assert.strictEqual(saved.firstName, "Jane");
    assert.strictEqual(saved.courseId, 4);
    assert.strictEqual(saved.websiteUserId, "web-7");
    assert.strictEqual(reg.courseLabel, "Practical Course (Online · Group)");
    assert.strictEqual(reg.status, "PENDING");
  });

  await test("createRegistration emails the bank transfer details and the slip upload link", async () => {
    stubCourse();
    repo.create = async (data) => makeReg(data);
    await new Promise((r) => setTimeout(r, 20)); // let earlier tests' background emails finish
    sent.length = 0;
    await service.createRegistration(FORM);
    await new Promise((r) => setTimeout(r, 20));
    const mail = sent.find((m) => m.name === "_sendMockExamEmail");
    assert.ok(mail, "bank transfer email sent");
    assert.match(mail.params.subject, /bank transfer/i);
    assert.ok(mail.params.text.includes(`/register/summary?id=${REF}`), "upload link in the email");
    assert.ok(mail.params.text.includes("LKR 15,000.00"), mail.params.text);
    sent.length = 0;
    await service.createRegistration({ ...FORM, sendPaymentEmail: false });
    assert.strictEqual(sent.length, 0);
  });

  await test("createRegistration reuses an unpaid registration for the same course", async () => {
    stubCourse();
    repo.findOpenRegistration = async () => makeReg({ status: "FAILED" });
    let created = false;
    let updated;
    repo.create = async () => {
      created = true;
    };
    repo.update = async (id, data) => (updated = makeReg({ ...data, registrationId: id }));
    const reg = await service.createRegistration({ ...FORM, phone: "0712345678" });
    assert.strictEqual(created, false);
    assert.strictEqual(updated.status, "PENDING");
    assert.strictEqual(updated.phone, "0712345678");
    assert.strictEqual(reg.reference, REF);
  });

  await test("getRegistration rejects malformed references", async () => {
    await expectStatus(service.getRegistration("../../etc"), 404);
    repo.findByReference = async () => null;
    await expectStatus(service.getRegistration(REF), 404);
  });

  await test("an approved slip provisions once and sends the welcome email to a new student", async () => {
    studentService.generateStudentCode = async () => "STU-2026-0042";
    let provisionArgs;
    repo.completePaid = async (id, args) => {
      provisionArgs = args;
      return {
        registration: makeReg({ status: "PAID", studentId: 5, newAccount: true }),
        newlyPaid: true,
        account: { created: true, password: args.newAccount.password, studentCode: "STU-2026-0042" },
        batchName: "Practical Nov Group",
      };
    };
    const result = await service.completePaidRegistration(9, { paymentMethod: "Bank Transfer", transactionRef: "SLIP-R1" });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(result.status, "PAID");
    assert.strictEqual(provisionArgs.paymentMethod, "Bank Transfer");
    assert.strictEqual(provisionArgs.transactionRef, "SLIP-R1");
    assert.strictEqual(provisionArgs.newAccount.studentCode, "STU-2026-0042");
    assert.ok(provisionArgs.newAccount.passwordHash && provisionArgs.newAccount.passwordHash !== provisionArgs.newAccount.password);
    const welcome = sent.find((m) => m.name === "sendStudentWelcomeEmail");
    assert.ok(welcome, "welcome email sent");
    assert.strictEqual(welcome.params.studentCode, "STU-2026-0042");
    assert.strictEqual(welcome.params.batchName, "Practical Nov Group");
  });

  await test("an approved slip tells an existing student the course was added", async () => {
    studentService.generateStudentCode = async () => "STU-2026-0043";
    repo.completePaid = async () => ({
      registration: makeReg({ status: "PAID", studentId: 5, newAccount: false }),
      newlyPaid: true,
      account: { created: false, studentCode: "STU-2026-0001" },
      batchName: null,
    });
    await service.completePaidRegistration(9);
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(sent.find((m) => m.name === "sendCourseRegistrationConfirmation"));
    assert.ok(!sent.find((m) => m.name === "sendStudentWelcomeEmail"));
  });

  restoreStubs();

  console.log("\n" + "=".repeat(80));
  console.log(`COURSE REGISTRATION TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");

  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  restoreStubs();
  console.error("Test runner crashed:", error);
  process.exit(1);
});
