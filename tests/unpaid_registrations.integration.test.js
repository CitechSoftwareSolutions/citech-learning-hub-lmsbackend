/**
 * Unpaid registrations (registered, but no bank slip) and their reminder emails, end to end
 * against a REAL PostgreSQL database.
 *
 * SAFETY: it only runs against a database on THIS machine, seeds its own rows (unique per run)
 * and deletes them afterwards. No email leaves the machine.
 *
 * Run:
 *   TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/citech npm run test:unpaid-registrations:db
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const TEST_URL = process.env.TEST_DATABASE_URL;
if (!TEST_URL) {
  console.log("Skipped: set TEST_DATABASE_URL to a LOCAL Postgres (see the header of this file).");
  process.exit(0);
}
let host = "";
try {
  host = new URL(TEST_URL).hostname;
} catch {
  /* handled below */
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
  console.error(`Refusing to run: TEST_DATABASE_URL host "${host}" is not local.`);
  process.exit(1);
}
process.env.DATABASE_URL = TEST_URL;
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test-access-secret";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test-refresh-secret";
process.env.R2_ACCOUNT_ID = "";
process.env.R2_ACCESS_KEY_ID = "";
process.env.R2_SECRET_ACCESS_KEY = "";
process.env.SMTP_HOST = "";
const STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "citech-unpaid-"));
process.env.SLIP_STORAGE_DIR = STORAGE_DIR;
require("nodemailer").createTestAccount = async () => {
  throw new Error("offline in tests");
};

const emailService = require("../src/services/email.service");
const outbox = [];
let mailDown = false;
emailService._sendMockExamEmail = async (mail) => {
  if (mailDown) return { sent: false, error: "mail server down" };
  outbox.push(mail);
  return { sent: true };
};
for (const name of ["sendStudentWelcomeEmail", "sendCourseRegistrationConfirmation", "sendCourseRegistrationAdminNotice"]) {
  emailService[name] = async () => ({ sent: true });
}

const app = require("../src/app");
const prisma = require("../src/config/db");
const registrations = require("../src/services/courseRegistration.service");
const bundles = require("../src/services/courseBundle.service");
const slips = require("../src/services/registrationSlip.service");
const unpaid = require("../src/services/unpaidRegistration.service");
const { createToken } = require("../src/middleware/auth.middleware");

const RUN = `unpaid${Date.now()}`;
const DAY = 86400000;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const slipFile = () => ({ buffer: PNG, originalname: "slip.png" });

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    process.exitCode = 1;
    console.error(`  FAIL ${name}\n`, err);
  }
}

const mine = async (extra = {}) => unpaid.listUnpaid({ search: RUN, limit: 100, ...extra });
const rowFor = async (who) => (await mine()).items.find((r) => r.email === mail(who));
const mail = (who) => `${who}.${RUN}@citech.example`;
const person = (who) => ({ firstName: who, lastName: "Test", email: mail(who), phone: "+94 71 000 0000", feeKey: "ONLINE_GROUP" });
const rejects = (promise, pattern) => assert.rejects(promise, (err) => pattern.test(err.message) || assert.fail(err.message));

async function main() {
  const created = { courses: [], bundle: null, workshops: [] };
  const admin = await prisma.user.create({
    data: { fullName: "Unpaid Test Admin", email: mail("admin"), passwordHash: "x", role: "ADMIN", status: "ACTIVE" },
  });
  try {
    const makeCourse = async (name, price) => {
      const course = await prisma.course.create({
        data: {
          courseName: `${name} ${RUN}`,
          price,
          durationWeeks: 12,
          status: "ACTIVE",
          currencyCode: "LKR",
          deliveryOptions: { create: { format: "ONLINE", mode: "GROUP", price } },
          paymentOptions: { create: { paymentType: "MONTHLY" } },
          batches: { create: { batchName: `${name}-${RUN}`, capacity: 30, accessStatus: "OPEN", status: "ACTIVE", startDate: new Date() } },
        },
      });
      created.courses.push(course.courseId);
      return course;
    };
    const [a, b, c] = [await makeCourse("Alpha", 8000), await makeCourse("Beta", 9000), await makeCourse("Gamma", 6000)];
    const offer = await prisma.courseOffer.create({
      data: {
        courseId: a.courseId,
        startsAt: new Date(Date.now() - DAY),
        endsAt: new Date(Date.now() + DAY),
        prices: { create: { format: "ONLINE", mode: "GROUP", offerPrice: 6500 } },
      },
    });
    const bundle = await prisma.courseBundle.create({
      data: {
        title: `Pack ${RUN}`,
        fullDiscountType: "AMOUNT",
        fullDiscountValue: 5000,
        fullStartsAt: new Date(Date.now() - DAY),
        fullEndsAt: new Date(Date.now() + DAY),
        courses: { create: [{ courseId: b.courseId }, { courseId: c.courseId }] },
      },
    });
    created.bundle = bundle.bundleId;
    const makeWorkshop = async (title, data = {}) => {
      const w = await prisma.workshop.create({
        data: { title: `${title} ${RUN}`, startsAt: new Date(Date.now() + 5 * DAY), venue: "Online", price: 2500, totalSlots: 5, status: "PUBLISHED", createdBy: admin.userId, ...data },
      });
      created.workshops.push(w.workshopId);
      return w;
    };
    const soon = await makeWorkshop("Soon");
    const past = await makeWorkshop("Past", { startsAt: new Date(Date.now() - DAY) });
    const book = (w, who, extra = {}) =>
      prisma.workshopBooking.create({
        data: { workshopId: w.workshopId, source: "WEBSITE", firstName: who, email: mail(who), amount: 2500, currencyCode: "LKR", ...extra },
      });

    const single = await registrations.createRegistration({ ...person("single"), courseId: a.courseId });
    await test("a course registration without a slip is listed with what is due now", async () => {
      const row = await rowFor("single");
      assert.strictEqual(row.amount, 6500);
      assert.strictEqual(row.previousAmount, null);
      assert.strictEqual(row.option, "Online · Group");
      assert.strictEqual(row.blockedReason, null);
      assert.strictEqual(row.isBundle, false);
    });

    await test("an installment registration shows the first installment", async () => {
      await registrations.createRegistration({ ...person("monthly"), courseId: b.courseId, paymentType: "MONTHLY" });
      const row = await rowFor("monthly");
      assert.strictEqual(row.amount, 3000);
      assert.match(row.paymentPlanName, /month/i);
    });

    const pack = await bundles.register(bundle.bundleId, person("bundle"));
    await test("a bundle purchase is one row with the bundle's total", async () => {
      const rows = (await mine()).items.filter((r) => r.email === mail("bundle"));
      assert.strictEqual(rows.length, 1);
      assert.strictEqual(rows[0].isBundle, true);
      assert.strictEqual(rows[0].amount, 10000);
      assert.match(rows[0].bundleCourses, /Beta.* \+ Gamma/);
    });

    await test("workshops: unpaid listed, past ones blocked, paid and free ones left out", async () => {
      await book(soon, "shop");
      await book(past, "late");
      await book(soon, "seated", { status: "PAID", slotNumber: 1 });
      await book(soon, "free", { amount: 0 });
      const { items, counts } = await mine({ type: "WORKSHOP" });
      assert.deepStrictEqual(items.map((r) => r.email).sort(), [mail("late"), mail("shop")].sort());
      assert.strictEqual(items.find((r) => r.email === mail("late")).blockedReason, "Already taken place");
      assert.deepStrictEqual(counts, { COURSE: 3, WORKSHOP: 2 });
    });

    await test("search and paging", async () => {
      assert.strictEqual((await unpaid.listUnpaid({ search: `Gamma ${RUN}` })).items[0].email, mail("bundle"), "finds a bundle by its course");
      assert.strictEqual((await unpaid.listUnpaid({ search: `%${RUN}` })).items.length, 0, "wildcards are plain text");
      const p2 = await mine({ limit: 2, page: 2 });
      assert.strictEqual(p2.items.length, 2);
      assert.deepStrictEqual(p2.pagination, { total: 5, page: 2, limit: 2, totalPages: 3 });
      await rejects(unpaid.listUnpaid({ type: "MOCK_EXAM" }), /Type must be/);
    });

    await test("a reminder has the amount, reference and upload link, and is counted once", async () => {
      const row = await rowFor("single");
      outbox.length = 0;
      const results = await Promise.allSettled([unpaid.sendReminder("course", row.id), unpaid.sendReminder("course", row.id)]);
      assert.strictEqual(results.filter((r) => r.status === "fulfilled").length, 1, "two at once send one email");
      assert.strictEqual(outbox.length, 1);
      assert.strictEqual(outbox[0].to, mail("single"));
      assert.match(outbox[0].text, /LKR 6,500\.00/);
      assert.ok(outbox[0].html.includes(`/register/summary?id=${single.reference}`));
      assert.strictEqual((await rowFor("single")).reminderCount, 1);
      await rejects(unpaid.sendReminder("course", row.id), /last 10 minutes/);
    });

    await test("a reminder that could not be emailed is not counted", async () => {
      const row = await rowFor("shop");
      mailDown = true;
      await rejects(unpaid.sendReminder("workshop", row.id), /could not be sent/);
      mailDown = false;
      assert.strictEqual((await rowFor("shop")).reminderCount, 0);
      outbox.length = 0;
      await unpaid.sendReminder("workshop", row.id);
      assert.match(outbox[0].text, /LKR 2,500\.00/);
      assert.match(outbox[0].html, /workshops\/booking\?ref=/);
    });

    await test("after an early bird offer ends, the list, email and payment page use today's price", async () => {
      await prisma.courseOffer.update({ where: { offerId: offer.offerId }, data: { endsAt: new Date(Date.now() - 1000) } });
      await prisma.courseRegistration.update({ where: { reference: single.reference }, data: { lastReminderAt: new Date(Date.now() - DAY) } });
      const row = await rowFor("single");
      assert.strictEqual(row.amount, 8000);
      assert.strictEqual(row.previousAmount, 6500);
      outbox.length = 0;
      await unpaid.sendReminder("course", row.id);
      assert.match(outbox[0].text, /LKR 8,000\.00/);
      assert.strictEqual((await registrations.getRegistration(single.reference)).amountDueNow, 8000);
    });

    await test("uploading a slip removes the row; a rejected slip brings it back", async () => {
      await slips.uploadForRegistration(pack.reference, slipFile());
      assert.strictEqual(await rowFor("bundle"), undefined);
      const lead = await prisma.courseRegistration.findUnique({ where: { reference: pack.reference }, include: { slips: true } });
      await rejects(unpaid.sendReminder("course", lead.registrationId), /already paid, or its bank slip/);
      await slips.reject(lead.slips[0].slipId, admin.userId, { reason: "Unreadable photo" });
      const row = await rowFor("bundle");
      assert.strictEqual(row.slipRejected, true);
      outbox.length = 0;
      await unpaid.sendReminder("course", row.id);
      assert.match(outbox[0].text, /could not be accepted/);
      assert.match(outbox[0].text, /LKR 10,000\.00/);
    });

    await test("a separate registration for a course already covered by a waiting slip is not listed", async () => {
      await registrations.createRegistration({ ...person("bundle"), courseId: b.courseId });
      assert.strictEqual((await mine()).items.filter((r) => r.email === mail("bundle")).length, 2);
      await slips.uploadForRegistration(pack.reference, slipFile());
      assert.strictEqual((await mine()).items.filter((r) => r.email === mail("bundle")).length, 0);
    });

    await test("an approved slip leaves nothing to chase", async () => {
      const waiting = await prisma.registrationSlip.findFirst({ where: { status: "PENDING", courseRegistration: { email: mail("bundle") } } });
      await slips.approve(waiting.slipId, admin.userId);
      assert.strictEqual((await mine()).items.filter((r) => r.email === mail("bundle")).length, 0);
    });

    await test("a bundle whose offer ended, or a closed course, cannot be reminded", async () => {
      await bundles.register(bundle.bundleId, person("tardy"));
      await prisma.courseBundle.update({ where: { bundleId: bundle.bundleId }, data: { fullEndsAt: new Date(Date.now() - 1000) } });
      const row = await rowFor("tardy");
      assert.strictEqual(row.blockedReason, "Bundle offer has ended");
      await rejects(unpaid.sendReminder("course", row.id), /bundle offer has ended/);
      await prisma.course.update({ where: { courseId: a.courseId }, data: { status: "INACTIVE" } });
      assert.strictEqual((await rowFor("single")).blockedReason, "Registration is closed");
    });

    await test("only admins can open it", async () => {
      const server = app.listen(0);
      try {
        const get = async (role) => {
          const headers = role ? { Authorization: `Bearer ${createToken({ userId: admin.userId, role }, process.env.JWT_ACCESS_SECRET)}` } : {};
          return (await fetch(`http://localhost:${server.address().port}/api/admin/unpaid-registrations`, { headers })).status;
        };
        assert.deepStrictEqual([await get(null), await get("STUDENT"), await get("ADMIN")], [401, 403, 200]);
      } finally {
        server.close();
      }
    });
  } finally {
    // Emails and settings lookups started in the background still use the database
    await new Promise((r) => setTimeout(r, 300));
    const emails = { contains: RUN };
    await prisma.registrationSlip.deleteMany({ where: { OR: [{ courseRegistration: { email: emails } }, { workshopBooking: { email: emails } }] } });
    await prisma.courseRegistration.deleteMany({ where: { email: emails } });
    await prisma.workshopBooking.deleteMany({ where: { workshopId: { in: created.workshops } } });
    await prisma.workshop.deleteMany({ where: { workshopId: { in: created.workshops } } });
    const enrolled = { batch: { courseId: { in: created.courses } } };
    await prisma.paymentInstallment.deleteMany({ where: { enrollment: enrolled } });
    await prisma.payment.deleteMany({ where: { enrollment: enrolled } });
    await prisma.enrollment.deleteMany({ where: enrolled });
    if (created.bundle) await prisma.courseBundle.deleteMany({ where: { bundleId: created.bundle } });
    await prisma.course.deleteMany({ where: { courseId: { in: created.courses } } });
    await prisma.student.deleteMany({ where: { user: { email: emails } } });
    await prisma.user.deleteMany({ where: { email: emails } });
    fs.rmSync(STORAGE_DIR, { recursive: true, force: true });
    await prisma.$disconnect();
  }
  console.log(`\n${passed} passed${process.exitCode ? ", with failures" : ""}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
