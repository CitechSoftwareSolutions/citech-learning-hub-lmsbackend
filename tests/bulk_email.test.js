/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Bulk email to students and WhatsApp group links: the link validator, announcements that are
 * also emailed, and the group link of a batch, workshop and mock exam.
 *
 * This suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon.
 * ZERO calls to SMTP, the MPGS gateway or Cloudflare R2.
 */

const assert = require("assert");

const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = { id: dbModulePath, filename: dbModulePath, loaded: true, exports: {} };

const announcementEmails = [];
const inviteEmails = [];
let failFor = new Set();
const emailModulePath = require.resolve("../src/services/email.service");
require.cache[emailModulePath] = {
  id: emailModulePath,
  filename: emailModulePath,
  loaded: true,
  exports: {
    async sendAnnouncementEmail(params) {
      if (failFor.has(params.to)) return { sent: false, error: "mailbox full" };
      announcementEmails.push(params);
      return { sent: true };
    },
    async sendWhatsappGroupInvite(params) {
      if (failFor.has(params.to)) throw new Error("smtp down");
      inviteEmails.push(params);
      return { sent: true };
    },
    async sendWorkshopBookingConfirmation(params) {
      workshopConfirmations.push(params);
      return { sent: true };
    },
  },
};
const workshopConfirmations = [];

const { parseWhatsappGroupUrl } = require("../src/utils/whatsappGroupUrl");
const announcementRepository = require("../src/repositories/announcement.repository");
const announcementService = require("../src/services/announcement.service");
const batchRepository = require("../src/repositories/batch.repository");
const batchService = require("../src/services/batch.service");
const workshopRepository = require("../src/repositories/workshop.repository");
const workshopService = require("../src/services/workshop.service");

let passed = 0;
let failed = 0;
async function test(name, fn) {
  announcementEmails.length = 0;
  inviteEmails.length = 0;
  workshopConfirmations.length = 0;
  failFor = new Set();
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

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const GROUP = "https://chat.whatsapp.com/AbCdEf123";
const USERS = [
  { userId: 1, fullName: "Ann One", email: "ann@example.com" },
  { userId: 2, fullName: "Ben Two", email: "ben@example.com" },
  { userId: 3, fullName: "Cy Three", email: "cy@example.com" },
];

async function run() {
  console.log("\n" + "=".repeat(80));
  console.log("BULK EMAIL & WHATSAPP GROUP TESTS — IN-MEMORY");
  console.log("=".repeat(80) + "\n");

  // --- the link ---------------------------------------------------------------

  await test("1. a WhatsApp invite link is accepted, a blank means none", () => {
    assert.strictEqual(parseWhatsappGroupUrl(`  ${GROUP} `), GROUP);
    assert.strictEqual(parseWhatsappGroupUrl(""), null);
    assert.strictEqual(parseWhatsappGroupUrl(undefined), null);
    assert.strictEqual(parseWhatsappGroupUrl(null), null);
  });

  await test("2. any other address is refused", () => {
    for (const bad of ["http://chat.whatsapp.com/x", "https://evil.example/x", "https://chat.whatsapp.com.evil.io/x", "javascript:alert(1)", "not a link"]) {
      assert.throws(() => parseWhatsappGroupUrl(bad), (e) => e.statusCode === 400, bad);
    }
  });

  // --- announcements ----------------------------------------------------------

  let created = [];
  let recorded = [];
  announcementRepository.findUserIdsByBatchIds = async () => [1, 2, 3];
  announcementRepository.createAnnouncementWithRecipients = async (payload) => {
    created.push(payload);
    return { notificationId: 55, title: payload.title, message: payload.message, createdAt: new Date() };
  };
  announcementRepository.findEmailTargets = async (ids) => USERS.filter((u) => ids.includes(u.userId));
  announcementRepository.recordEmailResult = async (id, counts) => recorded.push({ id, ...counts });
  const body = { title: "Exam moved", message: "New date on Friday.", audiences: [{ audienceType: "BATCH", targetId: 10 }, { audienceType: "BATCH", targetId: 11 }] };

  await test("3. an announcement is not emailed unless the admin asks", async () => {
    created = []; recorded = [];
    const result = await announcementService.createAnnouncement(body, [], { userId: 9 });
    await settle();
    assert.strictEqual(result.emailRequested, false);
    assert.strictEqual(created[0].emailRequested, false);
    assert.strictEqual(announcementEmails.length, 0);
    assert.strictEqual(recorded.length, 0);
  });

  await test("4. a requested announcement is emailed to every recipient and the count recorded", async () => {
    created = []; recorded = [];
    const result = await announcementService.createAnnouncement(
      { ...body, sendEmail: "true", linkAttachments: JSON.stringify([{ fileUrl: "https://example.com/doc", fileName: "Timetable" }]) },
      [],
      { userId: 9 }
    );
    assert.strictEqual(result.emailRequested, true);
    assert.strictEqual(created[0].emailRequested, true);
    await settle();
    assert.deepStrictEqual(announcementEmails.map((e) => e.to).sort(), ["ann@example.com", "ben@example.com", "cy@example.com"]);
    assert.strictEqual(announcementEmails[0].title, "Exam moved");
    assert.deepStrictEqual(announcementEmails[0].links, [{ label: "Timetable", url: "https://example.com/doc" }]);
    assert.deepStrictEqual(recorded, [{ id: 55, sent: 3, failed: 0 }]);
  });

  await test("5. one bad mailbox does not stop the others and is counted as failed", async () => {
    created = []; recorded = [];
    failFor = new Set(["ben@example.com"]);
    await announcementService.createAnnouncement({ ...body, sendEmail: true }, [], { userId: 9 });
    await settle();
    assert.strictEqual(announcementEmails.length, 2);
    assert.deepStrictEqual(recorded, [{ id: 55, sent: 2, failed: 1 }]);
  });

  // --- batch ------------------------------------------------------------------

  const batch = { batchId: 7, batchName: "Batch 12", whatsappGroupUrl: GROUP, course: { courseName: "Exam Prep" } };
  batchRepository.getBatchById = async () => batch;
  batchRepository.listBatchContacts = async () => [...USERS, { fullName: "Ann Again", email: "ANN@example.com" }];
  let saved = null;
  batchRepository.updateBatch = async (id, data) => { saved = { id, data }; return { ...batch, ...data }; };

  await test("6. a batch's group link goes to every student once, with the course and batch as the label", async () => {
    const result = await batchService.sendBatchGroupLink(7);
    assert.deepStrictEqual(result, { total: 3, sent: 3, failed: 0 });
    assert.strictEqual(inviteEmails.length, 3);
    assert.strictEqual(inviteEmails[0].groupLabel, "Exam Prep - Batch 12");
    assert.strictEqual(inviteEmails[0].whatsappUrl, GROUP);
  });

  await test("7. a failing send is counted, and a batch without a link cannot be sent", async () => {
    failFor = new Set(["cy@example.com"]);
    assert.deepStrictEqual(await batchService.sendBatchGroupLink(7), { total: 3, sent: 2, failed: 1 });
    batch.whatsappGroupUrl = null;
    await assert.rejects(() => batchService.sendBatchGroupLink(7), (e) => e.statusCode === 409);
    batch.whatsappGroupUrl = GROUP;
  });

  await test("8. the batch link can be set, cleared and is validated", async () => {
    await batchService.updateBatchGroupLink(7, { whatsappGroupUrl: GROUP });
    assert.deepStrictEqual(saved, { id: 7, data: { whatsappGroupUrl: GROUP } });
    await batchService.updateBatchGroupLink(7, { whatsappGroupUrl: "" });
    assert.strictEqual(saved.data.whatsappGroupUrl, null);
    await assert.rejects(() => batchService.updateBatchGroupLink(7, { whatsappGroupUrl: "https://example.com" }), (e) => e.statusCode === 400);
    await assert.rejects(() => batchService.updateBatchGroupLink(7, {}), (e) => e.statusCode === 400);
  });

  // --- workshop ---------------------------------------------------------------

  const workshop = { workshopId: 3, title: "Exam Skills", whatsappGroupUrl: GROUP, startsAt: new Date(), venue: "Hall", price: 0, currencyCode: "LKR", totalSlots: 10, status: "PUBLISHED" };
  workshopRepository.findWorkshopById = async () => workshop;
  workshopRepository.listBookings = async (id, { status }) => {
    assert.strictEqual(status, "PAID");
    return [
      { email: "w1@example.com", firstName: "W", lastName: "One" },
      { email: "w2@example.com", firstName: "W", lastName: "Two" },
    ];
  };

  await test("9. a workshop's group link goes to everyone with a confirmed seat", async () => {
    const result = await workshopService.sendGroupLink(3);
    assert.deepStrictEqual(result, { total: 2, sent: 2, failed: 0 });
    assert.strictEqual(inviteEmails[0].groupLabel, "Exam Skills");
    workshop.whatsappGroupUrl = null;
    await assert.rejects(() => workshopService.sendGroupLink(3), (e) => e.statusCode === 409);
    workshop.whatsappGroupUrl = GROUP;
  });

  await test("10. the workshop form accepts and validates the group link", async () => {
    let stored = null;
    workshopRepository.createWorkshop = async (data) => { stored = data; return { ...workshop, ...data }; };
    const base = { title: "T", venue: "V", startsAt: "2027-01-01T10:00:00Z", price: 0, totalSlots: 5 };
    const made = await workshopService.createWorkshop({ ...base, whatsappGroupUrl: GROUP }, 1);
    assert.strictEqual(stored.whatsappGroupUrl, GROUP);
    assert.strictEqual(made.whatsappGroupUrl, GROUP);
    await workshopService.createWorkshop(base, 1);
    assert.strictEqual(stored.whatsappGroupUrl, null);
    await assert.rejects(() => workshopService.createWorkshop({ ...base, whatsappGroupUrl: "https://example.com" }, 1), (e) => e.statusCode === 400);
  });

  console.log("\n" + "=".repeat(80));
  console.log(`BULK EMAIL TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");
  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  console.error("Test runner crashed:", error);
  process.exit(1);
});
