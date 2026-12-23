/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Public course catalogue (GET /api/public/courses, /api/public/courses/:courseId)
 * read by partner sites without a login.
 *
 * This suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon.
 */

const assert = require("assert");
const http = require("http");

// 1. Prevent src/config/db.js from instantiating pg.Pool or connecting anywhere
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = {
  id: dbModulePath,
  filename: dbModulePath,
  loaded: true,
  // No batch has a schedule label, so courses offer no schedule choice
  exports: { batch: { findMany: async () => [] } },
};

// 2. Import modules under test
const courseRepository = require("../src/repositories/course.repository");
const storageService = require("../src/services/storage.service");
const publicCourseService = require("../src/services/publicCourse.service");

const originals = {
  course: { ...courseRepository },
  storage: { ...storageService },
};

function restoreStubs() {
  Object.assign(courseRepository, originals.course);
  Object.assign(storageService, originals.storage);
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

/** Prisma returns Decimal objects for prices; they convert through toString */
function decimal(value) {
  return { toString: () => value };
}

const META = {
  instructor: "Alex Perera",
  level: "Exam Prep",
  deliveryModes: ["Online live interactive sessions", "Recordings provided"],
  whoCanApply: ["Learners preparing for the final exam"],
};

const PAID_COURSE = {
  courseId: 5,
  courseName: "Data Analysis Course",
  description: `A comprehensive programme.\n<!-- METADATA: ${JSON.stringify(META)} -->`,
  durationWeeks: 24,
  currencyCode: "LKR",
  isFree: false,
  coverImageKey: "course-covers/5.png",
  createdAt: new Date("2026-09-01T00:00:00Z"),
  modules: [
    { moduleName: "Foundations", moduleOrder: 1 },
    { moduleName: "Respiratory", moduleOrder: 2 },
  ],
  deliveryOptions: [
    { format: "ONLINE", mode: "GROUP", price: decimal("35000.00") },
    { format: "PHYSICAL", mode: "GROUP", price: decimal("40000.00") },
  ],
};

const FREE_COURSE = {
  courseId: 9,
  courseName: "Intro to Practical",
  description: "Free taster session.",
  durationWeeks: 1,
  currencyCode: "GBP",
  isFree: true,
  coverImageKey: null,
  createdAt: new Date("2026-09-10T00:00:00Z"),
  modules: [],
  // A stale row left from when the course was paid
  deliveryOptions: [{ format: "ONLINE", mode: "GROUP", price: decimal("100.00") }],
};

const PUBLIC_KEYS = [
  "courseId",
  "courseName",
  "synopsis",
  "level",
  "instructor",
  "deliveryModes",
  "whoCanApply",
  "durationWeeks",
  "isFree",
  "joinUrl",
  "isFeatured",
  "currencyCode",
  "coverImageKey",
  "createdAt",
  "modules",
  "offer",
  "deliveryOptions",
  "paymentTypes",
  "schedules",
  "courseCode",
  "category",
].sort();

async function run() {
  console.log("\nPUBLIC COURSE CATALOGUE TESTS\n");

  // -------------------------------------------------------------------------
  // Overview metadata parsing
  // -------------------------------------------------------------------------
  await test("1. The hidden metadata tag is split from the readable synopsis", async () => {
    const overview = publicCourseService.parseCourseOverview(PAID_COURSE.description);
    assert.strictEqual(overview.synopsis, "A comprehensive programme.");
    assert.strictEqual(overview.level, "Exam Prep");
    assert.strictEqual(overview.instructor, "Alex Perera");
    // Older free-text delivery lines are shown as one class mode: Online, Physical or Hybrid
    assert.deepStrictEqual(overview.deliveryModes, ["Online"]);
    assert.deepStrictEqual(overview.whoCanApply, META.whoCanApply);
  });

  await test("2. Unknown metadata fields and wrong types are dropped", async () => {
    const tag = JSON.stringify({ level: 42, instructor: ["x"], deliveryModes: "online", whoCanApply: [1, " ", "Teachers"], secret: "internal" });
    const overview = publicCourseService.parseCourseOverview(`Text <!-- METADATA: ${tag} -->`);
    assert.strictEqual(overview.level, null);
    assert.strictEqual(overview.instructor, null);
    assert.deepStrictEqual(overview.deliveryModes, []);
    assert.deepStrictEqual(overview.whoCanApply, ["Teachers"]);
    assert.ok(!("secret" in overview));
  });

  await test("3. Oversized metadata is capped", async () => {
    const tag = JSON.stringify({ level: "L".repeat(500), whoCanApply: Array.from({ length: 50 }, (_, i) => `Group ${i}`) });
    const overview = publicCourseService.parseCourseOverview(`<!-- METADATA: ${tag} -->`);
    assert.strictEqual(overview.level.length, 150);
    assert.strictEqual(overview.whoCanApply.length, 20);
  });

  await test("4. Malformed metadata never leaks into the synopsis", async () => {
    const overview = publicCourseService.parseCourseOverview("Plain text <!-- METADATA: {not json} -->");
    assert.strictEqual(overview.synopsis, "Plain text");
    assert.strictEqual(overview.level, null);
  });

  await test("5. A missing description gives an empty overview", async () => {
    const overview = publicCourseService.parseCourseOverview(null);
    assert.deepStrictEqual(overview, { synopsis: "", level: null, instructor: null, deliveryModes: [], whoCanApply: [] });
  });

  // -------------------------------------------------------------------------
  // Service
  // -------------------------------------------------------------------------
  await test("6. The catalogue returns only whitelisted fields, prices as numbers", async () => {
    courseRepository.getPublicCatalogueCourses = async () => [{ ...PAID_COURSE, batches: [{ liveUrl: "https://zoom.example" }] }];
    const [course] = await publicCourseService.listPublicCourses();
    assert.deepStrictEqual(Object.keys(course).sort(), PUBLIC_KEYS);
    assert.deepStrictEqual(course.deliveryOptions, [
      { format: "ONLINE", mode: "GROUP", price: 35000, originalPrice: 35000, offerPrice: null },
      { format: "PHYSICAL", mode: "GROUP", price: 40000, originalPrice: 40000, offerPrice: null },
    ]);
    assert.strictEqual(course.offer, null);
    assert.strictEqual(course.isFeatured, false);
    assert.deepStrictEqual(course.modules, PAID_COURSE.modules);
    assert.ok(!JSON.stringify(course).includes("METADATA"), "raw tag is not exposed");
  });

  // -------------------------------------------------------------------------
  // Featured courses and limited-time offers
  // -------------------------------------------------------------------------
  const DAY = 24 * 60 * 60 * 1000;
  const offerOf = (overrides = {}) => ({
    offerId: 3,
    label: "Early Bird",
    startsAt: new Date(Date.now() - DAY),
    endsAt: new Date(Date.now() + DAY),
    cancelledAt: null,
    prices: [{ format: "ONLINE", mode: "GROUP", offerPrice: decimal("28000.00") }],
    ...overrides,
  });

  await test("6a. A running offer charges its price and still shows the original", async () => {
    courseRepository.getPublicCatalogueCourses = async () => [{ ...PAID_COURSE, isFeatured: true, offers: [offerOf()] }];
    const [course] = await publicCourseService.listPublicCourses();
    assert.strictEqual(course.isFeatured, true);
    assert.deepStrictEqual(course.deliveryOptions, [
      { format: "ONLINE", mode: "GROUP", price: 28000, originalPrice: 35000, offerPrice: 28000 },
      { format: "PHYSICAL", mode: "GROUP", price: 40000, originalPrice: 40000, offerPrice: null },
    ]);
    assert.strictEqual(course.offer.label, "Early Bird");
    assert.ok(course.offer.endsAt instanceof Date);
    assert.ok(!("offerId" in course.offer) && !("prices" in course.offer), "only public offer fields");
  });

  await test("6b. Scheduled and ended offers are not shown or charged", async () => {
    const scheduled = offerOf({ startsAt: new Date(Date.now() + DAY), endsAt: new Date(Date.now() + 2 * DAY) });
    const cancelled = offerOf({ cancelledAt: new Date(Date.now() - 1000) });
    for (const offer of [scheduled, cancelled]) {
      courseRepository.getPublicCatalogueCourses = async () => [{ ...PAID_COURSE, offers: [offer] }];
      const [course] = await publicCourseService.listPublicCourses();
      assert.strictEqual(course.offer, null);
      assert.strictEqual(course.deliveryOptions[0].price, 35000);
    }
  });

  await test("6c. An offer price that is not below the main price is ignored", async () => {
    const notCheaper = offerOf({ prices: [{ format: "ONLINE", mode: "GROUP", offerPrice: decimal("36000.00") }] });
    courseRepository.getPublicCatalogueCourses = async () => [{ ...PAID_COURSE, offers: [notCheaper] }];
    const [course] = await publicCourseService.listPublicCourses();
    assert.strictEqual(course.offer, null);
    assert.strictEqual(course.deliveryOptions[0].price, 35000);
  });

  await test("7. Free courses never carry prices", async () => {
    courseRepository.getPublicCatalogueCourses = async () => [FREE_COURSE];
    const [course] = await publicCourseService.listPublicCourses();
    assert.strictEqual(course.isFree, true);
    assert.deepStrictEqual(course.deliveryOptions, []);
  });

  await test("8. One course is looked up by its numeric ID", async () => {
    let received = null;
    courseRepository.getPublicCatalogueCourses = async (options) => {
      received = options;
      return [PAID_COURSE];
    };
    const course = await publicCourseService.getPublicCourse("5");
    assert.deepStrictEqual(received, { courseId: 5 });
    assert.strictEqual(course.courseId, 5);
  });

  await test("9. Invalid IDs are rejected before reaching the database", async () => {
    let called = false;
    courseRepository.getPublicCatalogueCourses = async () => {
      called = true;
      return [];
    };
    await expectStatus(publicCourseService.getPublicCourse("abc"), 400);
    await expectStatus(publicCourseService.getPublicCourse("-3"), 400);
    await expectStatus(publicCourseService.getPublicCourse("1.5"), 400);
    assert.strictEqual(called, false);
  });

  await test("10. Inactive, draft or missing courses answer 404", async () => {
    courseRepository.getPublicCatalogueCourses = async () => [];
    await expectStatus(publicCourseService.getPublicCourse(77), 404, "Course not found");
  });

  // -------------------------------------------------------------------------
  // Routing: catalogue routes need no login and do not shadow the cover route
  // -------------------------------------------------------------------------
  await test("11. Catalogue routes answer without a token; admin course routes still demand one", async () => {
    courseRepository.getPublicCatalogueCourses = async ({ courseId } = {}) =>
      courseId === undefined ? [PAID_COURSE, FREE_COURSE] : courseId === 5 ? [PAID_COURSE] : [];
    courseRepository.getCourseSharingInfo = async () => ({ ...FREE_COURSE, coverImageKey: "course-covers/c.png" });
    storageService.getSignedDownloadUrl = async () => "https://signed.example.com/c.png";

    const app = require("../src/app");
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const base = `http://localhost:${server.address().port}`;
    try {
      const list = await fetch(`${base}/api/public/courses`);
      assert.strictEqual(list.status, 200, "public list");
      const listBody = await list.json();
      assert.strictEqual(listBody.count, 2);

      const one = await fetch(`${base}/api/public/courses/5`);
      assert.strictEqual(one.status, 200, "public detail");
      assert.strictEqual((await one.json()).data.courseName, PAID_COURSE.courseName);

      const missing = await fetch(`${base}/api/public/courses/6`);
      assert.strictEqual(missing.status, 404, "unknown course");

      const invalid = await fetch(`${base}/api/public/courses/abc`);
      assert.strictEqual(invalid.status, 400, "invalid id");

      const cover = await fetch(`${base}/api/public/courses/9/cover`, { redirect: "manual" });
      assert.strictEqual(cover.status, 302, "cover route still reachable");

      const admin = await fetch(`${base}/api/courses`);
      assert.strictEqual(admin.status, 401, "admin course list still needs a login");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  restoreStubs();

  console.log("\n" + "=".repeat(80));
  console.log(`PUBLIC COURSE CATALOGUE TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");

  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  restoreStubs();
  console.error("Test runner crashed:", error);
  process.exit(1);
});
