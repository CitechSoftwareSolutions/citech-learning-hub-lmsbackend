/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Workshop bookings: workshop validation, seat availability, the booking form and the
 * bank-transfer email (paid workshops are paid by bank slip, approved by an admin).
 *
 * This suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon.
 * ZERO calls to SMTP or Cloudflare R2.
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
    async sendWorkshopBookingConfirmation(params) {
      sentEmails.push(params);
      return { sent: true };
    },
    // The bank transfer email is built with the shared layout and sent through this
    _mockExamEmailHtml: () => "<html></html>",
    async _sendMockExamEmail(params) {
      paymentEmails.push(params);
      return { sent: true };
    },
  },
};

const workshopRepository = require("../src/repositories/workshop.repository");
const workshopService = require("../src/services/workshop.service");

const originals = { repo: { ...workshopRepository } };

function restoreStubs() {
  Object.assign(workshopRepository, originals.repo);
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

function makeWorkshop(overrides = {}) {
  return {
    workshopId: 7,
    title: "Practical Skills Mock Workshop",
    description: null,
    startsAt: inAWeek(),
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
    workshopId: 7,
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
    workshop: makeWorkshop(),
    ...overrides,
  };
}

/** Stub the repository for one workshop with `booked` paid seats */
function stubWorkshop(workshop, booked = 0) {
  workshopRepository.findWorkshopById = async () => workshop;
  workshopRepository.countPaidBookings = async (ids) => new Map(ids.map((id) => [id, booked]));
  workshopRepository.findPaidBookingByEmail = async () => null;
  workshopRepository.findOpenBooking = async () => null;
}

const FORM = { firstName: " Jane ", lastName: "Doe", email: "Jane@Example.com ", phone: "+94 77 123 4567" };

async function run() {
  console.log("\n" + "=".repeat(80));
  console.log("WORKSHOP BOOKING TESTS");
  console.log("=".repeat(80));

  // ── Admin workshop form ───────────────────────────────────────────────────────
  await test("createWorkshop requires title, venue, date, price and slots", async () => {
    const base = { title: "T", venue: "V", startsAt: inAWeek().toISOString(), price: 100, totalSlots: 10 };
    await expectStatus(workshopService.createWorkshop({ ...base, title: " " }, 1), 400, "Title");
    await expectStatus(workshopService.createWorkshop({ ...base, venue: "" }, 1), 400, "Venue");
    await expectStatus(workshopService.createWorkshop({ ...base, startsAt: "soon" }, 1), 400, "date");
    await expectStatus(workshopService.createWorkshop({ ...base, price: -1 }, 1), 400, "Price");
    await expectStatus(workshopService.createWorkshop({ ...base, totalSlots: 2.5 }, 1), 400, "slots");
  });

  await test("createWorkshop stores a DRAFT in LKR", async () => {
    let saved;
    workshopRepository.createWorkshop = async (data) => (saved = { workshopId: 1, ...data });
    const workshop = await workshopService.createWorkshop(
      { title: "T", venue: "V", startsAt: inAWeek().toISOString(), price: "15000", totalSlots: "20" },
      9
    );
    assert.strictEqual(saved.status, "DRAFT");
    assert.strictEqual(saved.currencyCode, "LKR");
    assert.strictEqual(saved.createdBy, 9);
    assert.strictEqual(workshop.availableSlots, 20);
    assert.strictEqual(workshop.isBookable, false);
  });

  await test("updateWorkshop refuses fewer slots than are already booked", async () => {
    stubWorkshop(makeWorkshop(), 5);
    await expectStatus(workshopService.updateWorkshop(7, { totalSlots: 4 }), 409, "5 slots");
  });

  await test("deleteWorkshop refuses an workshop with paid bookings", async () => {
    stubWorkshop(makeWorkshop(), 1);
    await expectStatus(workshopService.deleteWorkshop(7), 409, "Close it instead");
  });

  // ── Booking form ──────────────────────────────────────────────────────────
  await test("createBooking validates the form", async () => {
    stubWorkshop(makeWorkshop());
    await expectStatus(workshopService.createBooking(7, { ...FORM, email: "nope" }), 400, "email");
    await expectStatus(workshopService.createBooking(7, { ...FORM, phone: "" }), 400, "Phone");
  });

  await test("createBooking refuses draft, closed, past and full workshops", async () => {
    stubWorkshop(makeWorkshop({ status: "DRAFT" }));
    await expectStatus(workshopService.createBooking(7, FORM), 404);
    stubWorkshop(makeWorkshop({ status: "CLOSED" }));
    await expectStatus(workshopService.createBooking(7, FORM), 409, "closed");
    stubWorkshop(makeWorkshop({ startsAt: new Date(Date.now() - 1000) }));
    await expectStatus(workshopService.createBooking(7, FORM), 409, "already taken place");
    stubWorkshop(makeWorkshop({ totalSlots: 3 }), 3);
    await expectStatus(workshopService.createBooking(7, FORM), 409, "fully booked");
  });

  await test("an admin can keep a past workshop public and bookable", async () => {
    const past = new Date(Date.now() - 1000);
    stubWorkshop(makeWorkshop({ startsAt: past, keepPublicAfterDate: true }));
    assert.strictEqual((await workshopService.getPublicWorkshop(7)).isBookable, true);
    let saved;
    workshopRepository.createBooking = async (data) => (saved = makeBooking({ ...data }));
    await workshopService.createBooking(7, FORM);
    assert.ok(saved, "a booking is taken for a past workshop that is kept public");
    // Full or unpublished workshops stay unbookable even when kept public
    stubWorkshop(makeWorkshop({ startsAt: past, keepPublicAfterDate: true, totalSlots: 3 }), 3);
    await expectStatus(workshopService.createBooking(7, FORM), 409, "fully booked");
    stubWorkshop(makeWorkshop({ startsAt: past, keepPublicAfterDate: true, status: "CLOSED" }));
    await expectStatus(workshopService.createBooking(7, FORM), 409, "closed");
  });

  await test("updateWorkshop accepts keepPublicAfterDate only as a boolean", async () => {
    stubWorkshop(makeWorkshop());
    let saved;
    workshopRepository.updateWorkshop = async (id, data) => (saved = makeWorkshop(data));
    await expectStatus(workshopService.updateWorkshop(7, { keepPublicAfterDate: "yes" }), 400, "true or false");
    const updated = await workshopService.updateWorkshop(7, { keepPublicAfterDate: true });
    assert.strictEqual(saved.keepPublicAfterDate, true);
    assert.strictEqual(updated.keepPublicAfterDate, true);
  });

  await test("createBooking refuses an email that already holds a seat", async () => {
    stubWorkshop(makeWorkshop());
    workshopRepository.findPaidBookingByEmail = async () => ({ bookingId: 1 });
    await expectStatus(workshopService.createBooking(7, FORM), 409, "already has a confirmed slot");
  });

  await test("createBooking keeps a paid workshop's booking PENDING with the price snapshot", async () => {
    stubWorkshop(makeWorkshop());
    let saved;
    workshopRepository.createBooking = async (data) => (saved = makeBooking({ ...data }));
    const booking = await workshopService.createBooking(7, FORM, { studentId: 12 });
    assert.strictEqual(saved.email, "jane@example.com");
    assert.strictEqual(saved.firstName, "Jane");
    assert.strictEqual(saved.source, "LMS");
    assert.strictEqual(saved.studentId, 12);
    assert.strictEqual(Number(saved.amount), 30000);
    assert.strictEqual(booking.status, "PENDING");
    assert.strictEqual(booking.slotNumber, null);
    assert.strictEqual(sentEmails.length, 0);
  });

  await test("createBooking emails the bank details and a slip upload link for the site the candidate used", async () => {
    stubWorkshop(makeWorkshop());
    workshopRepository.createBooking = async (data) => makeBooking({ ...data });
    await workshopService.createBooking(7, FORM, { studentId: 12 });
    await workshopService.createBooking(7, FORM);
    assert.strictEqual(paymentEmails.length, 2);
    assert.ok(paymentEmails[0].text.includes(`/student/workshops?pay=${REF}`), paymentEmails[0].text);
    assert.ok(paymentEmails[1].text.includes(`/workshops/booking?ref=${REF}`), paymentEmails[1].text);
    assert.match(paymentEmails[0].subject, /bank transfer/i);
    assert.ok(paymentEmails[0].text.includes("LKR 30,000.00"));
    assert.ok(paymentEmails[0].text.includes("Colombo"));
  });

  await test("createBooking reuses an unpaid registration instead of adding another", async () => {
    stubWorkshop(makeWorkshop());
    workshopRepository.findOpenBooking = async () => makeBooking({ status: "FAILED", orderId: "WS3T1" });
    let created = false;
    let updated;
    workshopRepository.createBooking = async () => {
      created = true;
    };
    workshopRepository.updateBooking = async (id, data) => (updated = makeBooking({ ...data, bookingId: id }));
    const booking = await workshopService.createBooking(7, { ...FORM, phone: "0712345678" });
    assert.strictEqual(created, false);
    assert.strictEqual(updated.status, "PENDING");
    assert.strictEqual(updated.phone, "0712345678");
    assert.strictEqual(booking.reference, REF);
    assert.strictEqual(paymentEmails.length, 1);
  });

  await test("sendPaymentLink emails unpaid bookings only", async () => {
    stubWorkshop(makeWorkshop());
    workshopRepository.findBookingById = async () => makeBooking({ status: "PAID", slotNumber: 1 });
    await expectStatus(workshopService.sendPaymentLink(7, 3), 409, "already paid");
    workshopRepository.findBookingById = async () => makeBooking();
    await workshopService.sendPaymentLink(7, 3);
    assert.strictEqual(paymentEmails.length, 1);
  });

  await test("listStudentWorkshops lists each unpaid workshop once and hides workshops already paid for", async () => {
    workshopRepository.listWorkshops = async () => [];
    workshopRepository.countPaidBookings = async () => new Map();
    workshopRepository.listStudentPaidBookings = async () => [makeBooking({ workshopId: 8, status: "PAID", slotNumber: 2, workshop: makeWorkshop({ workshopId: 8 }) })];
    workshopRepository.listStudentOpenBookings = async () => [
      makeBooking({ reference: "a", workshopId: 7 }),
      makeBooking({ reference: "b", workshopId: 7 }),
      makeBooking({ reference: "c", workshopId: 8, workshop: makeWorkshop({ workshopId: 8 }) }),
    ];
    const result = await workshopService.listStudentWorkshops(12);
    assert.deepStrictEqual(result.pendingBookings.map((b) => b.reference), ["a"]);
    assert.strictEqual(result.myBookings.length, 1);
  });

  await test("createBooking confirms a free workshop at once and emails the slot", async () => {
    stubWorkshop(makeWorkshop({ price: 0 }));
    workshopRepository.createBooking = async (data) => makeBooking({ ...data, amount: 0 });
    const paid = makeBooking({ amount: 0, status: "PAID", slotNumber: 4, workshop: makeWorkshop({ price: 0 }) });
    workshopRepository.confirmBookingPaid = async () => ({ booking: paid, newlyPaid: true });
    workshopRepository.updateBooking = async () => paid;
    workshopRepository.findBookingById = async () => paid;
    const booking = await workshopService.createBooking(7, FORM);
    assert.strictEqual(booking.status, "PAID");
    assert.strictEqual(booking.slotNumber, 4);
    assert.strictEqual(sentEmails.length, 1);
    assert.strictEqual(sentEmails[0].slotNumber, 4);
    assert.strictEqual(sentEmails[0].venue, "Colombo");
  });

  await test("an admin can feature a workshop; it shows as featured publicly", async () => {
    stubWorkshop(makeWorkshop());
    let saved;
    workshopRepository.updateWorkshop = async (id, data) => (saved = makeWorkshop(data));
    await expectStatus(workshopService.updateWorkshop(7, { isFeatured: "yes" }), 400, "true or false");
    const updated = await workshopService.updateWorkshop(7, { isFeatured: true });
    assert.strictEqual(saved.isFeatured, true);
    assert.strictEqual(updated.isFeatured, true);
    stubWorkshop(makeWorkshop({ isFeatured: true }));
    assert.strictEqual((await workshopService.getPublicWorkshop(7)).isFeatured, true);
  });

  // ── Join link ─────────────────────────────────────────────────────────────
  await test("createWorkshop accepts an optional http(s) join link only", async () => {
    let saved;
    workshopRepository.createWorkshop = async (data) => (saved = { workshopId: 1, ...data });
    const base = { title: "T", venue: "Online", startsAt: inAWeek().toISOString(), price: 0, totalSlots: 10 };
    await expectStatus(workshopService.createWorkshop({ ...base, joinUrl: "javascript:alert(1)" }, 1), 400, "http");
    await expectStatus(workshopService.createWorkshop({ ...base, joinUrl: "not a link" }, 1), 400, "valid web address");
    const withLink = await workshopService.createWorkshop({ ...base, joinUrl: "https://zoom.us/j/123" }, 1);
    assert.strictEqual(saved.joinUrl, "https://zoom.us/j/123");
    assert.strictEqual(withLink.joinUrl, "https://zoom.us/j/123");
    await workshopService.createWorkshop({ ...base, joinUrl: "  " }, 1);
    assert.strictEqual(saved.joinUrl, null);
  });

  await test("the raw join link is for a paid LMS student only; a website guest uses their personal link", async () => {
    workshopRepository.countPaidBookings = async () => new Map();
    const join = "https://zoom.us/j/123";
    const shown = async (overrides) => {
      workshopRepository.findBookingByReference = async () => makeBooking({ workshop: makeWorkshop({ joinUrl: join }), ...overrides });
      return (await workshopService.getBooking(REF)).joinUrl;
    };
    assert.strictEqual(await shown({ source: "LMS" }), null, "unpaid: never");
    assert.strictEqual(await shown({ status: "PAID", slotNumber: 2, source: "LMS" }), join);
    assert.strictEqual(await shown({ status: "PAID", slotNumber: 2, source: "WEBSITE" }), null);

    // An LMS student's confirmation email carries the direct join link
    stubWorkshop(makeWorkshop({ price: 0, joinUrl: join }));
    const paid = makeBooking({ amount: 0, status: "PAID", source: "LMS", slotNumber: 4, workshop: makeWorkshop({ price: 0, joinUrl: join }) });
    workshopRepository.createBooking = async (data) => makeBooking({ ...data, amount: 0 });
    workshopRepository.confirmBookingPaid = async () => ({ booking: paid, newlyPaid: true });
    workshopRepository.updateBooking = async () => paid;
    workshopRepository.findBookingById = async () => paid;
    await workshopService.createBooking(7, FORM, { studentId: 12 });
    assert.strictEqual(sentEmails[0].joinUrl, join);
    assert.strictEqual(sentEmails[0].passUrl, null);
  });

  // ── Booking lookup ────────────────────────────────────────────────────────
  await test("getBooking hides other students' bookings and rejects malformed references", async () => {
    workshopRepository.findBookingByReference = async () => makeBooking({ studentId: 5 });
    workshopRepository.countPaidBookings = async () => new Map();
    await expectStatus(workshopService.getBooking(REF, { studentId: 6 }), 404);
    await expectStatus(workshopService.getBooking("../../etc"), 404);
    const own = await workshopService.getBooking(REF, { studentId: 5 });
    assert.strictEqual(own.reference, REF);
  });

  restoreStubs();

  console.log("\n" + "=".repeat(80));
  console.log(`WORKSHOP BOOKING TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");

  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  restoreStubs();
  console.error("Test runner crashed:", error);
  process.exit(1);
});
