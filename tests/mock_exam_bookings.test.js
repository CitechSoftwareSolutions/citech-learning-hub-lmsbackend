/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Physical mock exam bookings: exam validation, seat availability, the booking
 * form, payment return URLs and settling a booking with the payment gateway.
 *
 * This suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon.
 * ZERO calls to the MPGS gateway, SMTP or Cloudflare R2.
 */

const assert = require("assert");

// 1. Prevent src/config/db.js from instantiating pg.Pool or connecting anywhere
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = { id: dbModulePath, filename: dbModulePath, loaded: true, exports: {} };

// 2. Replace the email service so no SMTP transporter is created on import
const sentEmails = [];
const paymentEmails = [];
const emailModulePath = require.resolve("../src/services/email.service");
require.cache[emailModulePath] = {
  id: emailModulePath,
  filename: emailModulePath,
  loaded: true,
  exports: {
    async sendMockExamBookingConfirmation(params) {
      sentEmails.push(params);
      return { sent: true };
    },
    async sendMockExamPaymentRequest(params) {
      paymentEmails.push(params);
      return { sent: true };
    },
  },
};

const mockExamRepository = require("../src/repositories/mockExam.repository");
const mpgsService = require("../src/services/mpgs.service");
const mockExamService = require("../src/services/mockExam.service");

const originals = { repo: { ...mockExamRepository }, mpgs: { ...mpgsService } };

function restoreStubs() {
  Object.assign(mockExamRepository, originals.repo);
  Object.assign(mpgsService, originals.mpgs);
  sentEmails.length = 0;
  paymentEmails.length = 0;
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

const REF = "0f8c2a54-6b1e-4c1e-9d55-2f4b8f3c9a10";
const inAWeek = () => new Date(Date.now() + 7 * 864e5);

function makeExam(overrides = {}) {
  return {
    mockExamId: 7,
    title: "Final Mock Exam",
    description: null,
    examDate: inAWeek(),
    venue: "Colombo",
    price: 30000,
    currencyCode: "LKR",
    totalSlots: 16,
    status: "PUBLISHED",
    posterImageKey: null,
    ...overrides,
  };
}

function makeBooking(overrides = {}) {
  return {
    bookingId: 3,
    reference: REF,
    mockExamId: 7,
    studentId: null,
    source: "WEBSITE",
    firstName: "Jane",
    lastName: "Doe",
    email: "jane@example.com",
    phone: "0771234567",
    amount: 30000,
    currencyCode: "LKR",
    status: "PENDING",
    orderId: null,
    slotNumber: null,
    paidAt: null,
    mockExam: makeExam(),
    ...overrides,
  };
}

/** Stub the repository for one exam with `booked` paid seats */
function stubExam(exam, booked = 0) {
  mockExamRepository.findExamById = async () => exam;
  mockExamRepository.countPaidBookings = async (ids) => new Map(ids.map((id) => [id, booked]));
  mockExamRepository.findPaidBookingByEmail = async () => null;
  mockExamRepository.findOpenBooking = async () => null;
}

const FORM = { firstName: " Jane ", lastName: "Doe", email: "Jane@Example.com ", phone: "+94 77 123 4567" };

async function run() {
  console.log("\n" + "=".repeat(80));
  console.log("MOCK EXAM BOOKING TESTS");
  console.log("=".repeat(80));

  // ── Admin exam form ───────────────────────────────────────────────────────
  await test("createExam requires title, venue, date, price and slots", async () => {
    const base = { title: "T", venue: "V", examDate: inAWeek().toISOString(), price: 100, totalSlots: 10 };
    await expectStatus(mockExamService.createExam({ ...base, title: " " }, 1), 400, "Title");
    await expectStatus(mockExamService.createExam({ ...base, venue: "" }, 1), 400, "Venue");
    await expectStatus(mockExamService.createExam({ ...base, examDate: "soon" }, 1), 400, "date");
    await expectStatus(mockExamService.createExam({ ...base, price: -1 }, 1), 400, "Price");
    await expectStatus(mockExamService.createExam({ ...base, totalSlots: 2.5 }, 1), 400, "slots");
  });

  await test("createExam stores a DRAFT in the gateway currency", async () => {
    let saved;
    mockExamRepository.createExam = async (data) => (saved = { mockExamId: 1, ...data });
    const exam = await mockExamService.createExam(
      { title: "T", venue: "V", examDate: inAWeek().toISOString(), price: "15000", totalSlots: "20" },
      9
    );
    assert.strictEqual(saved.status, "DRAFT");
    assert.strictEqual(saved.currencyCode, "LKR");
    assert.strictEqual(saved.createdBy, 9);
    assert.strictEqual(exam.availableSlots, 20);
    assert.strictEqual(exam.isBookable, false);
  });

  await test("updateExam refuses fewer slots than are already booked", async () => {
    stubExam(makeExam(), 5);
    await expectStatus(mockExamService.updateExam(7, { totalSlots: 4 }), 409, "5 slots");
  });

  await test("deleteExam refuses an exam with paid bookings", async () => {
    stubExam(makeExam(), 1);
    await expectStatus(mockExamService.deleteExam(7), 409, "Close it instead");
  });

  // ── Booking form ──────────────────────────────────────────────────────────
  await test("createBooking validates the form", async () => {
    stubExam(makeExam());
    await expectStatus(mockExamService.createBooking(7, { ...FORM, email: "nope" }), 400, "email");
    await expectStatus(mockExamService.createBooking(7, { ...FORM, phone: "" }), 400, "Phone");
  });

  await test("createBooking refuses draft, closed, past and full exams", async () => {
    stubExam(makeExam({ status: "DRAFT" }));
    await expectStatus(mockExamService.createBooking(7, FORM), 404);
    stubExam(makeExam({ status: "CLOSED" }));
    await expectStatus(mockExamService.createBooking(7, FORM), 409, "closed");
    stubExam(makeExam({ examDate: new Date(Date.now() - 1000) }));
    await expectStatus(mockExamService.createBooking(7, FORM), 409, "already taken place");
    stubExam(makeExam({ totalSlots: 3 }), 3);
    await expectStatus(mockExamService.createBooking(7, FORM), 409, "fully booked");
  });

  await test("an admin can keep a past exam public and bookable", async () => {
    const past = new Date(Date.now() - 1000);
    stubExam(makeExam({ examDate: past, keepPublicAfterDate: true }));
    assert.strictEqual((await mockExamService.getPublicExam(7)).isBookable, true);
    let saved;
    mockExamRepository.createBooking = async (data) => (saved = makeBooking({ ...data }));
    await mockExamService.createBooking(7, FORM);
    assert.ok(saved, "a booking is taken for a past exam that is kept public");
    // Full or unpublished exams stay unbookable even when kept public
    stubExam(makeExam({ examDate: past, keepPublicAfterDate: true, totalSlots: 3 }), 3);
    await expectStatus(mockExamService.createBooking(7, FORM), 409, "fully booked");
    stubExam(makeExam({ examDate: past, keepPublicAfterDate: true, status: "CLOSED" }));
    await expectStatus(mockExamService.createBooking(7, FORM), 409, "closed");
  });

  await test("updateExam accepts keepPublicAfterDate only as a boolean", async () => {
    stubExam(makeExam());
    let saved;
    mockExamRepository.updateExam = async (id, data) => (saved = makeExam(data));
    await expectStatus(mockExamService.updateExam(7, { keepPublicAfterDate: "yes" }), 400, "true or false");
    const updated = await mockExamService.updateExam(7, { keepPublicAfterDate: true });
    assert.strictEqual(saved.keepPublicAfterDate, true);
    assert.strictEqual(updated.keepPublicAfterDate, true);
  });

  await test("an admin can feature a mock exam; it shows as featured publicly", async () => {
    stubExam(makeExam());
    let saved;
    mockExamRepository.updateExam = async (id, data) => (saved = makeExam(data));
    await expectStatus(mockExamService.updateExam(7, { isFeatured: "yes" }), 400, "true or false");
    const updated = await mockExamService.updateExam(7, { isFeatured: true });
    assert.strictEqual(saved.isFeatured, true);
    assert.strictEqual(updated.isFeatured, true);
    stubExam(makeExam({ isFeatured: true }));
    assert.strictEqual((await mockExamService.getPublicExam(7)).isFeatured, true);
  });

  await test("createBooking refuses an email that already holds a seat", async () => {
    stubExam(makeExam());
    mockExamRepository.findPaidBookingByEmail = async () => ({ bookingId: 1 });
    await expectStatus(mockExamService.createBooking(7, FORM), 409, "already has a confirmed slot");
  });

  await test("createBooking keeps a paid exam's booking PENDING with the price snapshot", async () => {
    stubExam(makeExam());
    let saved;
    mockExamRepository.createBooking = async (data) => (saved = makeBooking({ ...data }));
    const booking = await mockExamService.createBooking(7, FORM, { studentId: 12 });
    assert.strictEqual(saved.email, "jane@example.com");
    assert.strictEqual(saved.firstName, "Jane");
    assert.strictEqual(saved.source, "LMS");
    assert.strictEqual(saved.studentId, 12);
    assert.strictEqual(Number(saved.amount), 30000);
    assert.strictEqual(booking.status, "PENDING");
    assert.strictEqual(booking.slotNumber, null);
    assert.strictEqual(sentEmails.length, 0);
  });

  await test("createBooking emails a pay-now link to the site the candidate registered on", async () => {
    stubExam(makeExam());
    mockExamRepository.createBooking = async (data) => makeBooking({ ...data });
    await mockExamService.createBooking(7, FORM, { studentId: 12 });
    await mockExamService.createBooking(7, FORM);
    assert.strictEqual(paymentEmails.length, 2);
    assert.ok(paymentEmails[0].payUrl.endsWith(`/student/mock-exams?pay=${REF}`), paymentEmails[0].payUrl);
    assert.ok(paymentEmails[1].payUrl.endsWith(`/exams/booking?ref=${REF}`), paymentEmails[1].payUrl);
    assert.strictEqual(paymentEmails[0].amount, 30000);
    assert.strictEqual(paymentEmails[0].venue, "Colombo");
  });

  await test("createBooking reuses an unpaid registration instead of adding another", async () => {
    stubExam(makeExam());
    mockExamRepository.findOpenBooking = async () => makeBooking({ status: "FAILED", orderId: "MX3T1" });
    let created = false;
    let updated;
    mockExamRepository.createBooking = async () => {
      created = true;
    };
    mockExamRepository.updateBooking = async (id, data) => (updated = makeBooking({ ...data, bookingId: id }));
    const booking = await mockExamService.createBooking(7, { ...FORM, phone: "0712345678" });
    assert.strictEqual(created, false);
    assert.strictEqual(updated.status, "PENDING");
    assert.strictEqual(updated.phone, "0712345678");
    assert.strictEqual(booking.reference, REF);
    assert.strictEqual(paymentEmails.length, 1);
  });

  await test("sendPaymentLink emails unpaid bookings only", async () => {
    stubExam(makeExam());
    mockExamRepository.findBookingById = async () => makeBooking({ status: "PAID", slotNumber: 1 });
    await expectStatus(mockExamService.sendPaymentLink(7, 3), 409, "already paid");
    mockExamRepository.findBookingById = async () => makeBooking();
    await mockExamService.sendPaymentLink(7, 3);
    assert.strictEqual(paymentEmails.length, 1);
  });

  await test("listStudentExams lists each unpaid exam once and hides exams already paid for", async () => {
    mockExamRepository.listExams = async () => [];
    mockExamRepository.countPaidBookings = async () => new Map();
    mockExamRepository.listStudentPaidBookings = async () => [makeBooking({ mockExamId: 8, status: "PAID", slotNumber: 2, mockExam: makeExam({ mockExamId: 8 }) })];
    mockExamRepository.listStudentOpenBookings = async () => [
      makeBooking({ reference: "a", mockExamId: 7 }),
      makeBooking({ reference: "b", mockExamId: 7 }),
      makeBooking({ reference: "c", mockExamId: 8, mockExam: makeExam({ mockExamId: 8 }) }),
    ];
    const result = await mockExamService.listStudentExams(12);
    assert.deepStrictEqual(result.pendingBookings.map((b) => b.reference), ["a"]);
    assert.strictEqual(result.myBookings.length, 1);
  });

  await test("createBooking confirms a free exam at once and emails the slot", async () => {
    stubExam(makeExam({ price: 0 }));
    mockExamRepository.createBooking = async (data) => makeBooking({ ...data, amount: 0 });
    const paid = makeBooking({ amount: 0, status: "PAID", slotNumber: 4, mockExam: makeExam({ price: 0 }) });
    mockExamRepository.confirmBookingPaid = async () => ({ booking: paid, newlyPaid: true });
    mockExamRepository.updateBooking = async () => paid;
    mockExamRepository.findBookingById = async () => paid;
    const booking = await mockExamService.createBooking(7, FORM);
    assert.strictEqual(booking.status, "PAID");
    assert.strictEqual(booking.slotNumber, 4);
    assert.strictEqual(sentEmails.length, 1);
    assert.strictEqual(sentEmails[0].slotNumber, 4);
    assert.strictEqual(sentEmails[0].venue, "Colombo");
  });

  // ── Booking lookup ────────────────────────────────────────────────────────
  await test("getBooking hides other students' bookings and rejects malformed references", async () => {
    mockExamRepository.findBookingByReference = async () => makeBooking({ studentId: 5 });
    mockExamRepository.countPaidBookings = async () => new Map();
    await expectStatus(mockExamService.getBooking(REF, { studentId: 6 }), 404);
    await expectStatus(mockExamService.getBooking("../../etc"), 404);
    const own = await mockExamService.getBooking(REF, { studentId: 5 });
    assert.strictEqual(own.reference, REF);
  });

  // ── Checkout ──────────────────────────────────────────────────────────────
  await test("startCheckout only returns to allowed sites", async () => {
    mockExamRepository.findBookingByReference = async () => makeBooking();
    await expectStatus(mockExamService.startCheckout(REF, { returnUrl: "https://evil.example.com/r" }), 400, "allowed");
    await expectStatus(mockExamService.startCheckout(REF, {}), 400, "returnUrl");
  });

  await test("startCheckout creates a gateway session that returns with the booking reference", async () => {
    mockExamRepository.findBookingByReference = async () => makeBooking();
    stubExam(makeExam());
    let session;
    let savedOrderId;
    mpgsService.createCheckoutSession = async (params) => {
      session = params;
      return { sessionId: "SESSION0001" };
    };
    mockExamRepository.updateBooking = async (id, data) => {
      savedOrderId = data.orderId;
      return makeBooking(data);
    };
    const result = await mockExamService.startCheckout(REF, { returnUrl: "https://citech.example/exams/booking/result" });
    assert.strictEqual(result.sessionId, "SESSION0001");
    assert.strictEqual(session.amount, 30000);
    assert.strictEqual(session.merchantSiteUrl, "https://citech.example");
    assert.strictEqual(new URL(session.returnUrl).searchParams.get("ref"), REF);
    assert.ok(/^MX3T\d{10}$/.test(savedOrderId), savedOrderId);
    assert.strictEqual(session.orderId, savedOrderId);
  });

  await test("startCheckout settles an earlier paid order instead of charging again", async () => {
    mockExamRepository.findBookingByReference = async () => makeBooking({ orderId: "MX3T1" });
    stubExam(makeExam());
    mpgsService.getOrder = async () => ({ status: "CAPTURED", isPaid: true, isFailed: false, amount: 30000, currency: "LKR" });
    const paid = makeBooking({ status: "PAID", slotNumber: 2, orderId: "MX3T1" });
    mockExamRepository.confirmBookingPaid = async () => ({ booking: paid, newlyPaid: true });
    mockExamRepository.updateBooking = async () => paid;
    mockExamRepository.findBookingById = async () => paid;
    let sessionCreated = false;
    mpgsService.createCheckoutSession = async () => {
      sessionCreated = true;
      return { sessionId: "X" };
    };
    await expectStatus(
      mockExamService.startCheckout(REF, { returnUrl: "https://lms.citech.example/student/mock-exams/result" }),
      409,
      "already paid"
    );
    assert.strictEqual(sessionCreated, false);
  });

  // ── Verify ────────────────────────────────────────────────────────────────
  await test("verifyBooking confirms a captured order and emails once", async () => {
    mockExamRepository.findBookingByReference = async () => makeBooking({ orderId: "MX3T1" });
    mockExamRepository.countPaidBookings = async () => new Map([[7, 1]]);
    mpgsService.getOrder = async () => ({ status: "CAPTURED", isPaid: true, isFailed: false, amount: 30000, currency: "LKR" });
    const paid = makeBooking({ status: "PAID", slotNumber: 1, orderId: "MX3T1" });
    mockExamRepository.confirmBookingPaid = async () => ({ booking: paid, newlyPaid: true });
    mockExamRepository.updateBooking = async () => paid;
    mockExamRepository.findBookingById = async () => paid;
    const booking = await mockExamService.verifyBooking(REF);
    assert.strictEqual(booking.status, "PAID");
    assert.strictEqual(booking.slotNumber, 1);
    assert.strictEqual(sentEmails.length, 1);
  });

  await test("verifyBooking does not email again for an already confirmed booking", async () => {
    mockExamRepository.findBookingByReference = async () => makeBooking({ status: "PAID", slotNumber: 1, orderId: "MX3T1" });
    mockExamRepository.countPaidBookings = async () => new Map();
    let asked = false;
    mpgsService.getOrder = async () => {
      asked = true;
      return {};
    };
    const booking = await mockExamService.verifyBooking(REF);
    assert.strictEqual(booking.status, "PAID");
    assert.strictEqual(asked, false);
    assert.strictEqual(sentEmails.length, 0);
  });

  await test("verifyBooking ignores a paid order whose amount does not match", async () => {
    mockExamRepository.findBookingByReference = async () => makeBooking({ orderId: "MX3T1" });
    mockExamRepository.countPaidBookings = async () => new Map();
    mpgsService.getOrder = async () => ({ status: "CAPTURED", isPaid: true, isFailed: false, amount: 1, currency: "LKR" });
    let confirmed = false;
    mockExamRepository.confirmBookingPaid = async () => {
      confirmed = true;
    };
    const originalError = console.error;
    console.error = () => {};
    try {
      const booking = await mockExamService.verifyBooking(REF);
      assert.strictEqual(booking.status, "PENDING");
    } finally {
      console.error = originalError;
    }
    assert.strictEqual(confirmed, false);
  });

  await test("verifyBooking marks a declined order FAILED and leaves an unpaid one PENDING", async () => {
    mockExamRepository.findBookingByReference = async () => makeBooking({ orderId: "MX3T1" });
    mockExamRepository.countPaidBookings = async () => new Map();
    mockExamRepository.updateBooking = async (id, data) => makeBooking({ orderId: "MX3T1", ...data });
    mpgsService.getOrder = async () => ({ status: "DECLINED", isPaid: false, isFailed: true });
    assert.strictEqual((await mockExamService.verifyBooking(REF)).status, "FAILED");
    mpgsService.getOrder = async () => ({ status: null, isPaid: false, isFailed: false });
    assert.strictEqual((await mockExamService.verifyBooking(REF)).status, "PENDING");
  });

  restoreStubs();

  console.log("\n" + "=".repeat(80));
  console.log(`MOCK EXAM BOOKING TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");

  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  restoreStubs();
  console.error("Test runner crashed:", error);
  process.exit(1);
});
