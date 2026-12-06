/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Featured courses and limited-time offers (admin rules in courseOffer.service).
 *
 * This suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon.
 *
 * Run: npm run test:course-offers
 */

const assert = require("assert");

// 1. Prevent src/config/db.js from instantiating pg.Pool or connecting anywhere
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = { id: dbModulePath, filename: dbModulePath, loaded: true, exports: {} };

// 2. Import modules under test
const courseOfferRepository = require("../src/repositories/courseOffer.repository");
const courseOfferService = require("../src/services/courseOffer.service");

const originals = { ...courseOfferRepository };

const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();

function makeCourse(overrides = {}) {
  return {
    courseId: 1,
    courseName: "Practical Exam",
    isFree: false,
    isFeatured: false,
    featuredAt: null,
    currencyCode: "LKR",
    price: "100000.00",
    deliveryOptions: [
      { format: "ONLINE", mode: "GROUP", price: "100000.00", isActive: true },
      { format: "ONLINE", mode: "INDIVIDUAL", price: "150000.00", isActive: true },
    ],
    ...overrides,
  };
}

function makeOffer(overrides = {}) {
  return {
    offerId: 9,
    courseId: 1,
    label: "Early Bird",
    startsAt: new Date(Date.now() - DAY),
    endsAt: new Date(Date.now() + DAY),
    cancelledAt: null,
    createdAt: new Date(),
    prices: [{ format: "ONLINE", mode: "GROUP", offerPrice: "80000.00" }],
    _count: { enrollments: 0 },
    ...overrides,
  };
}

/** Stub the repository: no clashes, offers echo back what was saved */
function stubRepository({ course = makeCourse(), offer = null, clashes = [] } = {}) {
  const calls = { created: null, updated: null, deleted: null, featured: null };
  Object.assign(courseOfferRepository, {
    withCourseLock: async (_courseId, fn) => fn({}),
    findCourseForOffers: async () => course,
    findOffer: async () => offer,
    findOverlappingOffers: async () => clashes,
    createOffer: async (data) => {
      calls.created = data;
      return { offerId: 10, cancelledAt: null, createdAt: new Date(), _count: { enrollments: 0 }, ...data };
    },
    updateOffer: async (offerId, changes) => {
      calls.updated = changes;
      return { ...offer, ...changes, prices: changes.prices || offer.prices };
    },
    deleteOffer: async (offerId) => {
      calls.deleted = offerId;
    },
    setFeatured: async (courseId, data) => {
      calls.featured = data;
      return { courseId, courseName: course.courseName, ...data };
    },
  });
  return calls;
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  Object.assign(courseOfferRepository, originals);
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}\n        ${err.message}`);
  }
}

async function rejectsWith(promise, statusCode, messagePart) {
  await assert.rejects(promise, (err) => {
    assert.strictEqual(err.statusCode, statusCode, `expected ${statusCode}, got ${err.statusCode}: ${err.message}`);
    if (messagePart) assert.ok(err.message.includes(messagePart), `message was: ${err.message}`);
    return true;
  });
}

const validBody = () => ({
  label: "Early Bird",
  endsAt: iso(7 * DAY),
  prices: [{ format: "ONLINE", mode: "GROUP", offerPrice: 80000 }],
});

(async () => {
  console.log("Course offers and featured courses");

  // ---- create ----
  await test("creates an offer that starts now when no start is given", async () => {
    const calls = stubRepository();
    const offer = await courseOfferService.createOffer("1", validBody(), 5);
    assert.strictEqual(offer.status, "RUNNING");
    assert.strictEqual(calls.created.createdBy, 5);
    assert.deepStrictEqual(calls.created.prices, [{ format: "ONLINE", mode: "GROUP", offerPrice: 80000 }]);
    assert.strictEqual(offer.prices[0].savingPercent, 20);
  });

  await test("a future start makes a scheduled offer", async () => {
    stubRepository();
    const offer = await courseOfferService.createOffer("1", { ...validBody(), startsAt: iso(DAY) }, 5);
    assert.strictEqual(offer.status, "SCHEDULED");
  });

  await test("rejects an offer price that is not lower than the main price", async () => {
    stubRepository();
    const body = { ...validBody(), prices: [{ format: "ONLINE", mode: "GROUP", offerPrice: 100000 }] };
    await rejectsWith(courseOfferService.createOffer("1", body, 5), 400, "lower than the main price");
  });

  await test("rejects an offer price for a format the course does not offer", async () => {
    stubRepository();
    const body = { ...validBody(), prices: [{ format: "PHYSICAL", mode: "GROUP", offerPrice: 5000 }] };
    await rejectsWith(courseOfferService.createOffer("1", body, 5), 400, "not offered");
  });

  await test("rejects duplicate, empty and malformed prices", async () => {
    stubRepository();
    const dup = { ...validBody(), prices: [...validBody().prices, ...validBody().prices] };
    await rejectsWith(courseOfferService.createOffer("1", dup, 5), 400, "more than one");
    await rejectsWith(courseOfferService.createOffer("1", { ...validBody(), prices: [] }, 5), 400);
    const bad = { ...validBody(), prices: [{ format: "ONLINE", mode: "GROUP", offerPrice: "12.345" }] };
    await rejectsWith(courseOfferService.createOffer("1", bad, 5), 400, "2 decimals");
  });

  await test("rejects an end before the start, and a missing end", async () => {
    stubRepository();
    await rejectsWith(
      courseOfferService.createOffer("1", { ...validBody(), startsAt: iso(3 * DAY), endsAt: iso(2 * DAY) }, 5),
      400,
      "end after it starts"
    );
    await rejectsWith(courseOfferService.createOffer("1", { ...validBody(), endsAt: undefined }, 5), 400);
  });

  await test("rejects an offer that overlaps another one", async () => {
    stubRepository({ clashes: [{ offerId: 3, label: "Summer", startsAt: new Date(), endsAt: new Date(Date.now() + DAY) }] });
    await rejectsWith(courseOfferService.createOffer("1", validBody(), 5), 409, "cannot overlap");
  });

  await test("rejects an offer on a free course", async () => {
    stubRepository({ course: makeCourse({ isFree: true, deliveryOptions: [] }) });
    await rejectsWith(courseOfferService.createOffer("1", validBody(), 5), 400, "free course");
  });

  await test("404 for an unknown course", async () => {
    stubRepository({ course: null });
    await rejectsWith(courseOfferService.createOffer("1", validBody(), 5), 404);
  });

  // ---- update ----
  await test("a running offer can be extended", async () => {
    const calls = stubRepository({ offer: makeOffer() });
    const newEnd = iso(10 * DAY);
    await courseOfferService.updateOffer("1", "9", { endsAt: newEnd });
    assert.strictEqual(calls.updated.endsAt.toISOString(), newEnd);
  });

  await test("a running offer's prices can change (new registrations only)", async () => {
    const calls = stubRepository({ offer: makeOffer() });
    await courseOfferService.updateOffer("1", "9", { prices: [{ format: "ONLINE", mode: "GROUP", offerPrice: 70000 }] });
    assert.strictEqual(Number(calls.updated.prices[0].offerPrice), 70000);
  });

  await test("a running offer's start cannot change", async () => {
    stubRepository({ offer: makeOffer() });
    await rejectsWith(courseOfferService.updateOffer("1", "9", { startsAt: iso(DAY) }), 409, "start cannot change");
  });

  await test("a running offer cannot be moved to end in the past", async () => {
    stubRepository({ offer: makeOffer() });
    await rejectsWith(courseOfferService.updateOffer("1", "9", { endsAt: iso(-1000) }), 400);
  });

  await test("a scheduled offer can change its prices (existing prices kept when omitted)", async () => {
    const scheduled = makeOffer({ startsAt: new Date(Date.now() + DAY), endsAt: new Date(Date.now() + 5 * DAY) });
    const calls = stubRepository({ offer: scheduled });
    await courseOfferService.updateOffer("1", "9", { label: "Launch" });
    assert.deepStrictEqual(calls.updated.prices, [{ format: "ONLINE", mode: "GROUP", offerPrice: 80000 }]);
    await courseOfferService.updateOffer("1", "9", {
      prices: [{ format: "ONLINE", mode: "INDIVIDUAL", offerPrice: 120000 }],
    });
    assert.strictEqual(calls.updated.prices[0].mode, "INDIVIDUAL");
  });

  await test("an ended offer cannot be changed", async () => {
    stubRepository({ offer: makeOffer({ cancelledAt: new Date() }) });
    await rejectsWith(courseOfferService.updateOffer("1", "9", { label: "x" }), 409, "ended");
  });

  // ---- end / delete ----
  await test("ending a running offer sets cancelledAt", async () => {
    const calls = stubRepository({ offer: makeOffer() });
    const ended = await courseOfferService.endOffer("1", "9");
    assert.ok(calls.updated.cancelledAt instanceof Date);
    assert.strictEqual(ended.status, "ENDED");
  });

  await test("an already ended offer cannot be ended again", async () => {
    stubRepository({ offer: makeOffer({ endsAt: new Date(Date.now() - 1000) }) });
    await rejectsWith(courseOfferService.endOffer("1", "9"), 409);
  });

  await test("only a scheduled offer can be deleted", async () => {
    let calls = stubRepository({ offer: makeOffer() });
    await rejectsWith(courseOfferService.deleteOffer("1", "9"), 409, "End it instead");
    assert.strictEqual(calls.deleted, null);

    calls = stubRepository({ offer: makeOffer({ startsAt: new Date(Date.now() + DAY) }) });
    await courseOfferService.deleteOffer("1", "9");
    assert.strictEqual(calls.deleted, 9);
  });

  // ---- featured ----
  await test("featuring a course stamps featuredAt; unfeaturing clears it", async () => {
    let calls = stubRepository();
    await courseOfferService.setFeatured("1", { isFeatured: true });
    assert.ok(calls.featured.featuredAt instanceof Date);

    calls = stubRepository({ course: makeCourse({ isFeatured: true, featuredAt: new Date() }) });
    await courseOfferService.setFeatured("1", { isFeatured: false });
    assert.deepStrictEqual(calls.featured, { isFeatured: false, featuredAt: null });
  });

  await test("featuring an already featured course keeps its original featuredAt", async () => {
    const since = new Date("2026-10-01T00:00:00Z");
    const calls = stubRepository({ course: makeCourse({ isFeatured: true, featuredAt: since }) });
    const result = await courseOfferService.setFeatured("1", { isFeatured: true });
    assert.strictEqual(calls.featured, null);
    assert.strictEqual(result.featuredAt, since);
  });

  await test("isFeatured must be a boolean", async () => {
    stubRepository();
    await rejectsWith(courseOfferService.setFeatured("1", { isFeatured: "yes" }), 400);
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
