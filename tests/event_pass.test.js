/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Personal session links ("passes") for guests of online workshops and mock exams:
 * tokens, the time window, what the guest page may see, switching a link off and
 * on, and how the booking services issue and send them.
 *
 * This suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon: the database is a fake
 * object, and the email service is replaced.
 *
 * Run: node tests/event_pass.test.js
 */

const assert = require("assert");

// 1. A fake database that src/config/db.js hands to everything that requires it
const fakeDb = {
  workshopBooking: {},
  mockExamBooking: {},
};
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = { id: dbModulePath, filename: dbModulePath, loaded: true, exports: fakeDb };

// 2. Replace the email service so no SMTP transporter is created on import
const sent = [];
const emailModulePath = require.resolve("../src/services/email.service");
require.cache[emailModulePath] = {
  id: emailModulePath,
  filename: emailModulePath,
  loaded: true,
  exports: {
    async sendWorkshopBookingConfirmation(params) {
      sent.push({ kind: "workshop", ...params });
      return { sent: true };
    },
    async sendMockExamBookingConfirmation(params) {
      sent.push({ kind: "mock_exam", ...params });
      return { sent: true };
    },
  },
};

const passService = require("../src/services/eventPass.service");
const workshopRepository = require("../src/repositories/workshop.repository");
const workshopService = require("../src/services/workshop.service");
const mockExamRepository = require("../src/repositories/mockExam.repository");
const mockExamService = require("../src/services/mockExam.service");
const examRepoOriginals = { ...mockExamRepository };

const repoOriginals = { ...workshopRepository };
function restore() {
  Object.assign(workshopRepository, repoOriginals);
  Object.assign(mockExamRepository, examRepoOriginals);
  sent.length = 0;
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  restore();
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

// ── Sample data ─────────────────────────────────────────────────────────────

const HOUR = 3600e3;
const MIN = 60e3;
const T0 = new Date("2026-11-01T10:00:00Z"); // the session starts

function makeWorkshop(overrides = {}) {
  return {
    workshopId: 7,
    title: "Practical Communication Workshop",
    description: "Hands-on practice",
    startsAt: T0,
    endsAt: new Date(T0.getTime() + 2 * HOUR),
    venue: "Online (Zoom)",
    joinUrl: "https://zoom.us/j/123",
    price: 0,
    currencyCode: "LKR",
    totalSlots: 20,
    status: "PUBLISHED",
    posterImageKey: null,
    ...overrides,
  };
}

function makeExam(overrides = {}) {
  return {
    mockExamId: 5,
    title: "Final Mock Exam",
    description: null,
    examDate: T0,
    endsAt: null,
    venue: "Online",
    joinUrl: "https://meet.example.com/abc",
    posterImageKey: null,
    ...overrides,
  };
}

function makeBooking(overrides = {}) {
  return {
    bookingId: 3,
    workshopId: 7,
    reference: "0f8c2a54-6b1e-4c1e-9d55-2f4b8f3c9a10",
    status: "PAID",
    source: "WEBSITE",
    firstName: "Jane",
    lastName: "Doe",
    email: "jane@example.com",
    slotNumber: 4,
    amount: 0,
    currencyCode: "LKR",
    passTokenHash: null,
    passIssuedAt: null,
    passRevokedAt: null,
    passLastOpenedAt: null,
    ...overrides,
  };
}

const at = (ms) => new Date(T0.getTime() + ms);

async function run() {
  console.log("\n" + "=".repeat(80));
  console.log("EVENT PASS TESTS");
  console.log("=".repeat(80));

  // ── Tokens ────────────────────────────────────────────────────────────────
  await test("tokens are random, tagged by event kind, and only their hash is kept", () => {
    const a = passService.generateToken("workshop");
    const b = passService.generateToken("workshop");
    const m = passService.generateToken("mock_exam");
    assert.notStrictEqual(a.token, b.token);
    assert.ok(a.token.startsWith("w_") && m.token.startsWith("m_"));
    assert.ok(a.token.length >= 30, "long enough to be unguessable");
    assert.strictEqual(a.hash, passService.hashToken(a.token));
    assert.ok(!a.hash.includes(a.token));
    assert.ok(passService.passUrl(a.token).endsWith(`/join/${a.token}`));
  });

  // ── The time window ───────────────────────────────────────────────────────
  await test("the link opens 30 minutes before the start and stops 30 minutes after the end", () => {
    const w = passService.eventWindow("workshop", makeWorkshop());
    assert.strictEqual(w.opensAt.getTime(), T0.getTime() - 30 * MIN);
    assert.strictEqual(w.expiresAt.getTime(), T0.getTime() + 2 * HOUR + 30 * MIN);
  });

  await test("with no end time a session is taken to last 3 hours", () => {
    const w = passService.eventWindow("mock_exam", makeExam());
    assert.strictEqual(w.endsAt.getTime(), T0.getTime() + 3 * HOUR);
    assert.strictEqual(w.expiresAt.getTime(), T0.getTime() + 3 * HOUR + 30 * MIN);
  });

  // ── What the guest page may see ───────────────────────────────────────────
  await test("before the opening time the page knows the session but gets no join link", () => {
    const view = passService.buildPublicView("workshop", makeBooking(), makeWorkshop(), at(-31 * MIN));
    assert.strictEqual(view.state, "UPCOMING");
    assert.strictEqual(view.joinUrl, null);
    assert.strictEqual(view.event.title, "Practical Communication Workshop");
    assert.strictEqual(view.participant.firstName, "Jane");
    assert.strictEqual(view.opensAt.getTime(), T0.getTime() - 30 * MIN);
  });

  await test("from 30 minutes before the start until the end the join link is given", () => {
    for (const offset of [-30 * MIN, 0, HOUR, 2 * HOUR + 30 * MIN]) {
      const view = passService.buildPublicView("workshop", makeBooking(), makeWorkshop(), at(offset));
      assert.strictEqual(view.state, "LIVE", `offset ${offset / MIN} min`);
      assert.strictEqual(view.joinUrl, "https://zoom.us/j/123");
    }
  });

  await test("after the session the link is switched off and the join link is not given", () => {
    const view = passService.buildPublicView("workshop", makeBooking(), makeWorkshop(), at(2 * HOUR + 31 * MIN));
    assert.strictEqual(view.state, "ENDED");
    assert.strictEqual(view.joinUrl, null);
  });

  await test("an admin's switch-off wins at any time, and gives no join link", () => {
    const booking = makeBooking({ passRevokedAt: new Date() });
    const view = passService.buildPublicView("workshop", booking, makeWorkshop(), at(30 * MIN));
    assert.strictEqual(view.state, "DEACTIVATED");
    assert.strictEqual(view.joinUrl, null);
  });

  await test("the public view never contains anything beyond the guest and the one session", () => {
    const view = passService.buildPublicView("workshop", makeBooking({ phone: "0771234567", orderId: "X1" }), makeWorkshop(), at(0));
    const text = JSON.stringify(view);
    assert.ok(!text.includes("0771234567"), "no phone");
    assert.ok(!text.includes("X1"), "no payment order");
    assert.ok(!text.includes("passTokenHash"));
  });

  // ── Opening a link ────────────────────────────────────────────────────────
  function bookingsDb({ workshopBooking = null, mockExamBooking = null } = {}) {
    const calls = { updates: [], lookups: [] };
    fakeDb.workshopBooking = {
      findUnique: async (args) => {
        calls.lookups.push({ table: "workshop", ...args });
        return workshopBooking && workshopBooking.passTokenHash === args.where.passTokenHash ? workshopBooking : null;
      },
      update: async (args) => {
        calls.updates.push({ table: "workshop", ...args });
        if (workshopBooking) Object.assign(workshopBooking, args.data);
        return workshopBooking;
      },
    };
    fakeDb.mockExamBooking = {
      findUnique: async (args) => {
        calls.lookups.push({ table: "mock_exam", ...args });
        return mockExamBooking && mockExamBooking.passTokenHash === args.where.passTokenHash ? mockExamBooking : null;
      },
      update: async (args) => {
        calls.updates.push({ table: "mock_exam", ...args });
        if (mockExamBooking) Object.assign(mockExamBooking, args.data);
        return mockExamBooking;
      },
    };
    return calls;
  }

  await test("opening a valid link identifies the guest, and records the visit once in a while", async () => {
    const { token, hash } = passService.generateToken("workshop");
    const booking = makeBooking({ passTokenHash: hash, workshop: makeWorkshop() });
    const calls = bookingsDb({ workshopBooking: booking });

    const view = await passService.resolvePass(token, fakeDb, at(0));
    assert.strictEqual(view.participant.email, "jane@example.com");
    assert.strictEqual(view.state, "LIVE");
    assert.strictEqual(calls.lookups[0].where.passTokenHash, hash, "looked up by hash, never by the token");
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(calls.updates.length, 1, "first visit is recorded");

    await passService.resolvePass(token, fakeDb, at(MIN));
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(calls.updates.length, 1, "a visit a minute later is not written again");
  });

  await test("anything that is not a valid link is simply not found", async () => {
    const calls = bookingsDb();
    for (const bad of [undefined, "", "abc", "x_" + "a".repeat(30), "w_short", "../etc/passwd", "w_" + "a".repeat(100)]) {
      assert.strictEqual(await passService.resolvePass(bad, fakeDb, at(0)), null, String(bad));
    }
    assert.strictEqual(await passService.resolvePass(passService.generateToken("workshop").token, fakeDb, at(0)), null);
    assert.strictEqual(calls.updates.length, 0);
  });

  await test("an unpaid booking's link opens nothing", async () => {
    const { token, hash } = passService.generateToken("mock_exam");
    bookingsDb({ mockExamBooking: makeBooking({ passTokenHash: hash, status: "PENDING", mockExam: makeExam() }) });
    assert.strictEqual(await passService.resolvePass(token, fakeDb, at(0)), null);
  });

  await test("a mock exam link opens the mock exam, not a workshop", async () => {
    const { token, hash } = passService.generateToken("mock_exam");
    bookingsDb({ mockExamBooking: makeBooking({ passTokenHash: hash, mockExam: makeExam() }) });
    const view = await passService.resolvePass(token, fakeDb, at(0));
    assert.strictEqual(view.kind, "mock_exam");
    assert.strictEqual(view.event.title, "Final Mock Exam");
  });

  // ── Issuing, switching off and on ─────────────────────────────────────────
  await test("issuing a new link replaces the old one and switches the guest back on", async () => {
    const first = passService.generateToken("workshop");
    const booking = makeBooking({ passTokenHash: first.hash, passRevokedAt: new Date(), workshop: makeWorkshop() });
    bookingsDb({ workshopBooking: booking });

    const issued = await passService.issuePass("workshop", 3, fakeDb, at(-HOUR));
    assert.notStrictEqual(issued.token, first.token);
    assert.strictEqual(booking.passRevokedAt, null);
    assert.strictEqual(booking.passTokenHash, passService.hashToken(issued.token));
    assert.strictEqual(await passService.resolvePass(first.token, fakeDb, at(0)), null, "the old link no longer works");
    assert.ok(await passService.resolvePass(issued.token, fakeDb, at(0)));
  });

  await test("switching a link off keeps it and switching it back on restores it", async () => {
    const { token, hash } = passService.generateToken("workshop");
    const booking = makeBooking({ passTokenHash: hash, workshop: makeWorkshop() });
    bookingsDb({ workshopBooking: booking });

    await passService.setRevoked("workshop", 3, true, fakeDb, at(0));
    assert.ok(booking.passRevokedAt, "revoked, row and hash kept");
    assert.strictEqual(booking.passTokenHash, hash);
    assert.strictEqual((await passService.resolvePass(token, fakeDb, at(MIN))).state, "DEACTIVATED");

    await passService.setRevoked("workshop", 3, false, fakeDb, at(0));
    assert.strictEqual((await passService.resolvePass(token, fakeDb, at(MIN))).state, "LIVE");
  });

  // ── Who gets one ──────────────────────────────────────────────────────────
  await test("only a paid website booking for an online session gets a link", () => {
    const online = makeWorkshop();
    assert.strictEqual(passService.isPassEligible(makeBooking(), online), true);
    assert.strictEqual(passService.isPassEligible(makeBooking({ source: "LMS" }), online), false, "LMS students use their login");
    assert.strictEqual(passService.isPassEligible(makeBooking({ status: "PENDING" }), online), false);
    assert.strictEqual(passService.isPassEligible(makeBooking(), makeWorkshop({ joinUrl: null })), false, "in-person: nothing to join");
  });

  await test("an online exam is taken through the link, so every paid booking of it gets one", () => {
    const exam = makeExam({ joinUrl: null, onlineExam: true });
    assert.strictEqual(passService.isOnline(exam), true, "answered in the system counts as online");
    assert.strictEqual(passService.isPassEligible(makeBooking(), exam), true);
    assert.strictEqual(passService.isPassEligible(makeBooking({ source: "LMS" }), exam), true);
    assert.strictEqual(passService.isPassEligible(makeBooking({ status: "PENDING" }), exam), false);
    assert.strictEqual(passService.isPassEligible(makeBooking({ source: "LMS" }), makeExam({ onlineExam: false })), false, "a live session joined by link stays website-only");
  });

  await test("what an admin sees: none, active, expired or switched off", () => {
    const w = makeWorkshop();
    assert.strictEqual(passService.adminPassView("workshop", makeBooking(), w, at(0)).status, "NONE");
    const withPass = makeBooking({ passTokenHash: "h", passIssuedAt: at(-HOUR) });
    assert.strictEqual(passService.adminPassView("workshop", withPass, w, at(0)).status, "ACTIVE");
    assert.strictEqual(passService.adminPassView("workshop", withPass, w, at(3 * HOUR)).status, "EXPIRED");
    assert.strictEqual(passService.adminPassView("workshop", { ...withPass, passRevokedAt: at(-1) }, w, at(0)).status, "DEACTIVATED");
    const view = passService.adminPassView("workshop", withPass, w, at(0));
    assert.strictEqual(view.eligible, true);
    assert.ok(!JSON.stringify(view).includes('"h"'), "the hash is never shown");
  });

  // ── Entering the times and the link ───────────────────────────────────────
  await test("an end time and a join link are validated", () => {
    assert.strictEqual(passService.parseEndsAt(""), null);
    assert.strictEqual(passService.parseEndsAt(undefined), null);
    assert.ok(passService.parseEndsAt("2026-11-01T12:00:00Z") instanceof Date);
    assert.throws(() => passService.parseEndsAt("soon"), /valid date/);
    assert.throws(() => passService.assertEndsAfterStart(T0, new Date(T0.getTime() - 1)), /after the start/);
    assert.throws(() => passService.assertEndsAfterStart(T0, T0), /after the start/);
    passService.assertEndsAfterStart(T0, null);
    assert.strictEqual(passService.parseJoinUrl("  "), null);
    assert.strictEqual(passService.parseJoinUrl("https://zoom.us/j/1"), "https://zoom.us/j/1");
    assert.throws(() => passService.parseJoinUrl("javascript:alert(1)"), /http/);
    assert.throws(() => passService.parseJoinUrl("nope"), /valid web address/);
  });

  // ── The booking service ───────────────────────────────────────────────────
  await test("a website guest's confirmation carries a session link instead of the raw join link", async () => {
    const booking = makeBooking({ workshop: makeWorkshop() });
    const calls = bookingsDb({ workshopBooking: booking });
    workshopRepository.updateBooking = async () => booking;

    // confirmBookingPaid then sendConfirmationEmail run inside the service; drive the email part through resend
    workshopRepository.findBookingById = async () => ({ ...booking, workshop: makeWorkshop() });
    const result = await workshopService.resendConfirmation(7, 3);

    assert.strictEqual(sent.length, 1);
    assert.ok(sent[0].passUrl && sent[0].passUrl.includes("/join/w_"), sent[0].passUrl);
    assert.strictEqual(sent[0].joinUrl, null, "the raw join link is not emailed to a website guest");
    assert.strictEqual(calls.updates[0].data.passRevokedAt, null);
    assert.ok(result.pass, "the admin sees the pass state");
  });

  await test("an LMS student's confirmation keeps the direct join link and gets no pass", async () => {
    const booking = makeBooking({ source: "LMS", workshop: makeWorkshop() });
    const calls = bookingsDb({ workshopBooking: booking });
    workshopRepository.updateBooking = async () => booking;
    workshopRepository.findBookingById = async () => booking;

    await workshopService.resendConfirmation(7, 3);
    assert.strictEqual(sent[0].passUrl, null);
    assert.strictEqual(sent[0].joinUrl, "https://zoom.us/j/123");
    assert.strictEqual(calls.updates.length, 0, "no pass is issued for an LMS student");
  });

  await test("the candidate's own booking never carries the raw join link for a website guest", async () => {
    workshopRepository.findBookingByReference = async () => makeBooking({ passTokenHash: "h", workshop: makeWorkshop() });
    workshopRepository.countPaidBookings = async () => new Map();
    const view = await workshopService.getBooking(makeBooking().reference);
    assert.strictEqual(view.joinUrl, null);
    assert.strictEqual(view.hasPass, true);
    assert.ok(!JSON.stringify(view).includes("zoom.us"));
  });

  await test("an admin can switch a guest's link off and on, but only if one was issued", async () => {
    const booking = makeBooking({ passTokenHash: "h", workshop: makeWorkshop() });
    bookingsDb({ workshopBooking: booking });
    workshopRepository.findBookingById = async () => ({ ...booking, workshop: makeWorkshop() });

    const off = await workshopService.deactivatePass(7, 3);
    assert.ok(booking.passRevokedAt);
    assert.ok(off.pass);
    await workshopService.reactivatePass(7, 3);
    assert.strictEqual(booking.passRevokedAt, null);

    workshopRepository.findBookingById = async () => ({ ...makeBooking(), workshop: makeWorkshop() });
    await expectStatus(workshopService.deactivatePass(7, 3), 409, "no session link");
    workshopRepository.findBookingById = async () => ({ ...booking, workshopId: 99, workshop: makeWorkshop() });
    await expectStatus(workshopService.deactivatePass(7, 3), 404);
  });

  await test("a guest can ask for their link again, with limits", async () => {
    const ref = makeBooking().reference;
    const base = { passTokenHash: "h", workshop: makeWorkshop({ startsAt: new Date(Date.now() + HOUR), endsAt: null }) };

    // Fine: an old link, nothing recent
    let booking = makeBooking({ ...base, passIssuedAt: new Date(Date.now() - HOUR) });
    bookingsDb({ workshopBooking: booking });
    workshopRepository.findBookingByReference = async () => booking;
    workshopRepository.updateBooking = async () => booking;
    assert.deepStrictEqual(await workshopService.resendPassByReference(ref), { sent: true });
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].to, "jane@example.com", "always to the email on the booking");

    // Too soon
    booking = makeBooking({ ...base, passIssuedAt: new Date() });
    workshopRepository.findBookingByReference = async () => booking;
    await expectStatus(workshopService.resendPassByReference(ref), 429, "just sent");

    // Switched off by an admin: a guest cannot undo that
    booking = makeBooking({ ...base, passIssuedAt: new Date(Date.now() - HOUR), passRevokedAt: new Date() });
    workshopRepository.findBookingByReference = async () => booking;
    await expectStatus(workshopService.resendPassByReference(ref), 409, "switched off");

    // Session over
    booking = makeBooking({ passTokenHash: "h", passIssuedAt: new Date(Date.now() - HOUR), workshop: makeWorkshop({ startsAt: new Date(Date.now() - 10 * HOUR), endsAt: new Date(Date.now() - 9 * HOUR) }) });
    workshopRepository.findBookingByReference = async () => booking;
    await expectStatus(workshopService.resendPassByReference(ref), 409, "ended");

    // Not a booking with a pass, or not a booking at all
    workshopRepository.findBookingByReference = async () => makeBooking({ source: "LMS", workshop: makeWorkshop() });
    await expectStatus(workshopService.resendPassByReference(ref), 409, "does not have");
    workshopRepository.findBookingByReference = async () => null;
    await expectStatus(workshopService.resendPassByReference(ref), 404);
    await expectStatus(workshopService.resendPassByReference("../../x"), 404);
  });

  await test("the end time must come after the start when an admin saves a workshop", async () => {
    workshopRepository.findWorkshopById = async () => makeWorkshop();
    workshopRepository.countPaidBookings = async () => new Map();
    await expectStatus(workshopService.updateWorkshop(7, { endsAt: new Date(T0.getTime() - HOUR).toISOString() }), 400, "after the start");
    let saved;
    workshopRepository.updateWorkshop = async (id, data) => (saved = makeWorkshop(data));
    const out = await workshopService.updateWorkshop(7, { endsAt: new Date(T0.getTime() + 4 * HOUR).toISOString() });
    assert.ok(saved.endsAt instanceof Date);
    assert.strictEqual(out.isOnline, true);
    assert.ok(!("joinUrl" in out) || out.joinUrl, "the admin view may include the join link");
  });

  await test("an online mock exam works the same way: a website guest gets a session link, an admin can switch it", async () => {
    const booking = makeBooking({ bookingId: 3, mockExamId: 5, mockExam: makeExam() });
    delete booking.workshopId;
    const calls = bookingsDb({ mockExamBooking: booking });
    mockExamRepository.updateBooking = async () => booking;
    mockExamRepository.findBookingById = async () => ({ ...booking, mockExam: makeExam() });

    const result = await mockExamService.resendConfirmation(5, 3);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].kind, "mock_exam");
    assert.ok(sent[0].passUrl.includes("/join/m_"), sent[0].passUrl);
    assert.strictEqual(sent[0].joinUrl, null);
    assert.strictEqual(calls.updates[0].table, "mock_exam");
    assert.strictEqual(result.pass.eligible, true);

    await mockExamService.deactivatePass(5, 3);
    assert.ok(booking.passRevokedAt);
    await mockExamService.reactivatePass(5, 3);
    assert.strictEqual(booking.passRevokedAt, null);
  });

  await test("a mock exam's public details say it is online but never include the join link", async () => {
    mockExamRepository.findExamById = async () => makeExam({ status: "PUBLISHED", price: 0, totalSlots: 10, currencyCode: "LKR" });
    mockExamRepository.countPaidBookings = async () => new Map();
    const view = await mockExamService.getPublicExam(5);
    assert.strictEqual(view.isOnline, true);
    assert.ok(!JSON.stringify(view).includes("meet.example.com"));
    mockExamRepository.findExamById = async () => makeExam({ status: "PUBLISHED", price: 0, totalSlots: 10, currencyCode: "LKR", joinUrl: null });
    assert.strictEqual((await mockExamService.getPublicExam(5)).isOnline, false);
  });

  restore();

  console.log("\n" + "=".repeat(80));
  console.log(`EVENT PASS TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");

  if (failed > 0) process.exit(1);
  process.exit(0);
}

run().catch((error) => {
  console.error("Test runner crashed:", error);
  process.exit(1);
});
