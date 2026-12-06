/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Course formats (Online / Physical pricing), free courses, public free-course
 * page, free-course notifications and course cover images.
 *
 * This suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon.
 * ZERO operations to Cloudflare R2.
 */

const assert = require("assert");
const http = require("http");

// 1. Prevent src/config/db.js from instantiating pg.Pool or connecting anywhere
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = {
  id: dbModulePath,
  filename: dbModulePath,
  loaded: true,
  exports: {},
};

// 2. Import modules under test
const courseRepository = require("../src/repositories/course.repository");
const announcementRepository = require("../src/repositories/announcement.repository");
const storageService = require("../src/services/storage.service");
const courseService = require("../src/services/course.service");
const freeCourseService = require("../src/services/freeCourse.service");
const courseCoverService = require("../src/services/courseCover.service");

const originals = {
  course: { ...courseRepository },
  announcement: { ...announcementRepository },
  storage: { ...storageService },
};

function restoreStubs() {
  Object.assign(courseRepository, originals.course);
  Object.assign(announcementRepository, originals.announcement);
  Object.assign(storageService, originals.storage);
}

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4]);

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

/** Record what the service hands the repository on create */
function captureCreate() {
  const calls = { withRelations: null, simple: null };
  courseRepository.createCourseWithRelations = async (course, delivery, payment) => {
    calls.withRelations = { course, delivery, payment };
    return { courseId: 1, ...course };
  };
  courseRepository.createCourse = async (course) => {
    calls.simple = { course };
    return { courseId: 1, ...course };
  };
  return calls;
}

const BASE_COURSE = { courseName: "Theory Mastery", durationWeeks: 12, currencyCode: "GBP" };

async function run() {
  console.log("\nCourse formats, free courses & covers\n");

  // -------------------------------------------------------------------------
  // Online / Physical pricing
  // -------------------------------------------------------------------------
  await test("1. Both formats, each with Individual and Group prices, are stored with their format", async () => {
    const calls = captureCreate();
    await courseService.createCourse({
      ...BASE_COURSE,
      deliveryOptions: [
        { format: "ONLINE", mode: "INDIVIDUAL", price: 600 },
        { format: "ONLINE", mode: "GROUP", price: 400 },
        { format: "PHYSICAL", mode: "INDIVIDUAL", price: 900 },
        { format: "physical", mode: "GROUP", price: 700 },
      ],
      paymentOptions: ["FULL_PAYMENT"],
    });
    const { delivery, course } = calls.withRelations;
    assert.deepStrictEqual(
      delivery.map((d) => `${d.format}:${d.mode}:${d.price}`),
      ["ONLINE:INDIVIDUAL:600", "ONLINE:GROUP:400", "PHYSICAL:INDIVIDUAL:900", "PHYSICAL:GROUP:700"]
    );
    assert.strictEqual(course.price, 400, "legacy price is the online group price");
    assert.strictEqual(course.isFree, false);
  });

  await test("2. A single format with a single mode is accepted", async () => {
    const calls = captureCreate();
    await courseService.createCourse({
      ...BASE_COURSE,
      deliveryOptions: [{ format: "PHYSICAL", mode: "INDIVIDUAL", price: 950 }],
    });
    assert.strictEqual(calls.withRelations.delivery.length, 1);
    assert.strictEqual(calls.withRelations.course.price, 950);
  });

  await test("3. Options without a format (older clients) default to ONLINE", async () => {
    const calls = captureCreate();
    await courseService.createCourse({
      ...BASE_COURSE,
      deliveryOptions: [
        { mode: "INDIVIDUAL", price: 600 },
        { mode: "GROUP", price: 400 },
      ],
    });
    assert.deepStrictEqual(calls.withRelations.delivery.map((d) => d.format), ["ONLINE", "ONLINE"]);
    assert.strictEqual(calls.withRelations.course.price, 400);
  });

  await test("4. Legacy price falls back to the physical group price when there is no online group", async () => {
    const calls = captureCreate();
    await courseService.createCourse({
      ...BASE_COURSE,
      deliveryOptions: [
        { format: "ONLINE", mode: "INDIVIDUAL", price: 600 },
        { format: "PHYSICAL", mode: "GROUP", price: 700 },
      ],
    });
    assert.strictEqual(calls.withRelations.course.price, 700);
  });

  await test("5. The same mode may appear once per format, but not twice in one format", async () => {
    captureCreate();
    await expectStatus(
      courseService.createCourse({
        ...BASE_COURSE,
        deliveryOptions: [
          { format: "ONLINE", mode: "GROUP", price: 1 },
          { mode: "GROUP", price: 2 },
        ],
      }),
      400,
      "Duplicate delivery mode"
    );
  });

  await test("6. An unknown format is rejected", async () => {
    captureCreate();
    await expectStatus(
      courseService.createCourse({ ...BASE_COURSE, deliveryOptions: [{ format: "HYBRID", mode: "GROUP", price: 1 }] }),
      400,
      "Invalid course format"
    );
  });

  await test("7. A paid course still requires a price", async () => {
    captureCreate();
    await expectStatus(courseService.createCourse({ ...BASE_COURSE }), 400, "Price is required");
  });

  // -------------------------------------------------------------------------
  // Free courses
  // -------------------------------------------------------------------------
  await test("8. A free course needs no price and drops any prices or payment plans sent", async () => {
    const calls = captureCreate();
    await courseService.createCourse({
      ...BASE_COURSE,
      isFree: true,
      price: 999,
      deliveryOptions: [{ format: "ONLINE", mode: "GROUP", price: 400 }],
      paymentOptions: ["FULL_PAYMENT"],
    });
    assert.strictEqual(calls.withRelations, null, "no delivery/payment rows are created");
    assert.strictEqual(calls.simple.course.price, 0);
    assert.strictEqual(calls.simple.course.isFree, true);
  });

  await test("9. isFree must be a boolean", async () => {
    captureCreate();
    await expectStatus(courseService.createCourse({ ...BASE_COURSE, price: 1, isFree: "yes" }), 400, "isFree");
  });

  await test("10. Switching a course to free clears its price, delivery options and payment plans", async () => {
    let updateArgs = null;
    courseRepository.getCourseById = async () => ({ courseId: 5 });
    courseRepository.updateCourse = async (...args) => {
      updateArgs = args;
      return { courseId: 5 };
    };
    await courseService.updateCourse(5, {
      isFree: true,
      deliveryOptions: [{ format: "ONLINE", mode: "GROUP", price: 10 }],
      paymentOptions: ["MONTHLY"],
    });
    const [, payload, delivery, payment] = updateArgs;
    assert.strictEqual(payload.isFree, true);
    assert.strictEqual(payload.price, 0);
    assert.deepStrictEqual(delivery, [], "delivery options are replaced with none");
    assert.deepStrictEqual(payment, [], "payment options are replaced with none");
  });

  await test("11. Updating delivery options keeps each option's format", async () => {
    let updateArgs = null;
    courseRepository.getCourseById = async () => ({ courseId: 5 });
    courseRepository.updateCourse = async (...args) => {
      updateArgs = args;
      return { courseId: 5 };
    };
    await courseService.updateCourse(5, {
      isFree: false,
      deliveryOptions: [
        { format: "PHYSICAL", mode: "GROUP", price: 10 },
        { mode: "GROUP", price: 8 },
      ],
    });
    assert.strictEqual(updateArgs[1].isFree, false);
    assert.deepStrictEqual(updateArgs[2].map((d) => d.format), ["PHYSICAL", "ONLINE"]);
    assert.strictEqual(updateArgs[3], null, "payment options untouched when not sent");
  });

  // -------------------------------------------------------------------------
  // Share message and link
  // -------------------------------------------------------------------------
  const FREE_COURSE = {
    courseId: 9,
    courseName: "Intro to Study Skills",
    description: 'A short intro.\n\n<!-- METADATA: {"instructor":"Tutor X"} -->',
    status: "ACTIVE",
    isFree: true,
    coverImageKey: null,
  };

  await test("12. The share message names the course, strips hidden metadata and carries the common link", async () => {
    courseRepository.getCourseSharingInfo = async () => FREE_COURSE;
    const share = await freeCourseService.getFreeCourseShare(9, "https://lms.example.com/lms/?x=1#top");
    assert.strictEqual(share.shareLink, "https://lms.example.com/lms/free-courses", "origin and LMS path kept, query dropped");
    assert.ok(share.shareMessage.includes("Intro to Study Skills"));
    assert.ok(share.shareMessage.includes("A short intro."));
    assert.ok(share.shareMessage.includes(share.shareLink));
    assert.ok(!share.shareMessage.includes("METADATA"), "metadata tag must not leak");
    assert.strictEqual(share.isPubliclyListed, true);
  });

  await test("13. Every free course shares the same link", async () => {
    courseRepository.getCourseSharingInfo = async (id) => ({ ...FREE_COURSE, courseId: id, courseName: `Course ${id}` });
    const a = await freeCourseService.getFreeCourseShare(1, "https://lms.example.com");
    const b = await freeCourseService.getFreeCourseShare(2, "https://lms.example.com");
    assert.strictEqual(a.shareLink, b.shareLink);
  });

  await test("14. A non-http baseUrl is rejected", async () => {
    courseRepository.getCourseSharingInfo = async () => FREE_COURSE;
    await expectStatus(freeCourseService.getFreeCourseShare(9, "javascript:alert(1)"), 400, "baseUrl");
  });

  await test("15. Paid courses have no share link", async () => {
    courseRepository.getCourseSharingInfo = async () => ({ ...FREE_COURSE, isFree: false });
    await expectStatus(freeCourseService.getFreeCourseShare(9), 409);
  });

  // -------------------------------------------------------------------------
  // Notifying students
  // -------------------------------------------------------------------------
  await test("16. Notifying sends the share message to every active student with the link attached", async () => {
    let payload = null;
    courseRepository.getCourseSharingInfo = async () => FREE_COURSE;
    announcementRepository.findAllStudentUserIds = async () => [11, 12, 13];
    announcementRepository.createAnnouncementWithRecipients = async (p) => {
      payload = p;
      return { notificationId: 77 };
    };
    const result = await freeCourseService.notifyStudentsAboutFreeCourse(9, "https://lms.example.com", { userId: 1 });
    assert.strictEqual(result.notified, true);
    assert.strictEqual(result.recipientCount, 3);
    assert.deepStrictEqual(payload.recipientUserIds, [11, 12, 13]);
    assert.deepStrictEqual(payload.audiences, [{ audienceType: "ALL" }]);
    assert.strictEqual(payload.message, result.shareMessage, "students receive exactly the copyable message");
    assert.deepStrictEqual(payload.attachments, [
      { kind: "LINK", fileUrl: "https://lms.example.com/free-courses", fileName: "Free courses" },
    ]);
    assert.strictEqual(payload.createdBy, 1);
  });

  await test("17. A draft free course cannot be announced (it is not on the public page yet)", async () => {
    courseRepository.getCourseSharingInfo = async () => ({ ...FREE_COURSE, status: "DRAFT" });
    await expectStatus(freeCourseService.notifyStudentsAboutFreeCourse(9, null, { userId: 1 }), 409, "Active");
  });

  await test("18. With no students, nothing is created and the caller is told", async () => {
    let created = false;
    courseRepository.getCourseSharingInfo = async () => FREE_COURSE;
    announcementRepository.findAllStudentUserIds = async () => [];
    announcementRepository.createAnnouncementWithRecipients = async () => {
      created = true;
    };
    const result = await freeCourseService.notifyStudentsAboutFreeCourse(9, null, { userId: 1 });
    assert.strictEqual(result.notified, false);
    assert.strictEqual(created, false);
  });

  // -------------------------------------------------------------------------
  // Public free-course data
  // -------------------------------------------------------------------------
  await test("19. The public course lists upcoming sessions across batches in time order", async () => {
    courseRepository.getPublicFreeCourses = async () => [
      {
        courseId: 9,
        courseName: "Intro",
        description: null,
        durationWeeks: 2,
        coverImageKey: "course-covers/a.png",
        createdAt: new Date(),
        modules: [],
        batches: [
          { batchId: 1, batchName: "B1", courseSessions: [{ sessionId: 2, scheduledStartAt: "2026-10-10T10:00:00Z" }] },
          { batchId: 2, batchName: "B2", courseSessions: [{ sessionId: 1, scheduledStartAt: "2026-10-01T10:00:00Z" }] },
        ],
      },
    ];
    const course = await freeCourseService.getPublicFreeCourse(9);
    assert.deepStrictEqual(course.upcomingSessions.map((s) => s.sessionId), [1, 2]);
    assert.strictEqual(course.upcomingSessions[0].batchName, "B2");
    assert.ok(!("price" in course) && !("batches" in course), "no pricing or batch internals leak");
  });

  await test("20. A course that is not an active free course answers 404 publicly", async () => {
    courseRepository.getPublicFreeCourses = async () => [];
    await expectStatus(freeCourseService.getPublicFreeCourse(3), 404);
  });

  // -------------------------------------------------------------------------
  // Cover images
  // -------------------------------------------------------------------------
  await test("21. A cover must really be an image, whatever its declared type", async () => {
    courseRepository.getCourseSharingInfo = async () => FREE_COURSE;
    await expectStatus(
      courseCoverService.uploadCourseCover(9, { buffer: Buffer.from("%PDF-1.7 not an image"), mimetype: "image/png" }),
      400,
      "JPEG, PNG or WebP"
    );
  });

  await test("22. Replacing a cover stores the new image, then removes the old one", async () => {
    const deleted = [];
    let uploaded = null;
    courseRepository.getCourseSharingInfo = async () => ({ ...FREE_COURSE, coverImageKey: "course-covers/old.png" });
    courseRepository.setCourseCoverKey = async (courseId, key) => ({ courseId, coverImageKey: key });
    storageService.uploadFile = async (args) => {
      uploaded = args;
      return { key: "course-covers/new.png", fileUrl: "x" };
    };
    storageService.deleteFile = async (key) => deleted.push(key);

    const result = await courseCoverService.uploadCourseCover(9, { buffer: PNG_BYTES, mimetype: "application/octet-stream" });
    assert.strictEqual(result.coverImageKey, "course-covers/new.png");
    assert.strictEqual(uploaded.folder, "course-covers");
    assert.strictEqual(uploaded.mimetype, "image/png", "type comes from the bytes");
    assert.deepStrictEqual(deleted, ["course-covers/old.png"]);
  });

  await test("23. If saving the key fails, the fresh upload is removed and the old cover kept", async () => {
    const deleted = [];
    courseRepository.getCourseSharingInfo = async () => ({ ...FREE_COURSE, coverImageKey: "course-covers/old.png" });
    courseRepository.setCourseCoverKey = async () => {
      throw new Error("db down");
    };
    storageService.uploadFile = async () => ({ key: "course-covers/new.png", fileUrl: "x" });
    storageService.deleteFile = async (key) => deleted.push(key);

    let threw = false;
    try {
      await courseCoverService.uploadCourseCover(9, { buffer: PNG_BYTES });
    } catch {
      threw = true;
    }
    assert.ok(threw);
    assert.deepStrictEqual(deleted, ["course-covers/new.png"]);
  });

  await test("24. Deleting a course also removes its cover from storage", async () => {
    const deleted = [];
    courseRepository.getCourseWithDependencyCounts = async () => ({
      courseId: 9,
      _count: { batches: 0, modules: 0, questionBank: 0, paymentPlans: 0, lecturerAssignments: 0 },
    });
    courseRepository.deleteCourse = async () => ({ courseId: 9, coverImageKey: "course-covers/c.png" });
    storageService.deleteFile = async (key) => deleted.push(key);
    await courseService.deleteCourse(9);
    assert.deepStrictEqual(deleted, ["course-covers/c.png"]);
  });

  // -------------------------------------------------------------------------
  // Physical venue
  // -------------------------------------------------------------------------
  const PHYSICAL_COURSE = {
    courseId: 5,
    courseName: "Skills Workshop",
    physicalVenue: "Room 1, Colombo Learning Centre",
    deliveryOptions: [
      { format: "ONLINE", mode: "GROUP", price: 400 },
      { format: "PHYSICAL", mode: "GROUP", price: 700 },
    ],
  };

  /** Stub an update of PHYSICAL_COURSE and capture any venue announcement */
  function stubVenueUpdate(existing = PHYSICAL_COURSE, enrolledUserIds = [21, 22, 22]) {
    const captured = { updateArgs: null, announcement: null };
    courseRepository.getCourseById = async () => existing;
    courseRepository.updateCourse = async (...args) => {
      captured.updateArgs = args;
      return { courseId: existing.courseId, courseName: existing.courseName };
    };
    announcementRepository.findUserIdsByCourseIds = async () => enrolledUserIds;
    announcementRepository.createAnnouncementWithRecipients = async (payload) => {
      captured.announcement = payload;
      return { notificationId: 88 };
    };
    return captured;
  }

  await test("26. A physical course is created with its venue", async () => {
    const calls = captureCreate();
    await courseService.createCourse({
      ...BASE_COURSE,
      physicalVenue: "  Room 1, Colombo  ",
      deliveryOptions: [{ format: "PHYSICAL", mode: "GROUP", price: 700 }],
    });
    assert.strictEqual(calls.withRelations.course.physicalVenue, "Room 1, Colombo");
  });

  await test("27. An online-only or free course stores no venue", async () => {
    const calls = captureCreate();
    await courseService.createCourse({
      ...BASE_COURSE,
      physicalVenue: "Room 1",
      deliveryOptions: [{ format: "ONLINE", mode: "GROUP", price: 400 }],
    });
    assert.strictEqual(calls.withRelations.course.physicalVenue, null);

    await courseService.createCourse({ ...BASE_COURSE, isFree: true, physicalVenue: "Room 1" });
    assert.strictEqual(calls.simple.course.physicalVenue, null);
  });

  await test("28. A venue longer than 500 characters is rejected", async () => {
    captureCreate();
    await expectStatus(
      courseService.createCourse({
        ...BASE_COURSE,
        physicalVenue: "x".repeat(501),
        deliveryOptions: [{ format: "PHYSICAL", mode: "GROUP", price: 1 }],
      }),
      400,
      "500"
    );
  });

  await test("29. Editing the venue notifies each enrolled student once", async () => {
    const captured = stubVenueUpdate();
    const result = await courseService.updateCourse(5, { physicalVenue: "Hall B, Kandy" }, 1);

    assert.strictEqual(captured.updateArgs[1].physicalVenue, "Hall B, Kandy");
    assert.deepStrictEqual(result.venueNotification, { notified: true, notificationId: 88, recipientCount: 2 });
    const a = captured.announcement;
    assert.deepStrictEqual(a.recipientUserIds, [21, 22], "duplicate enrollments are notified once");
    assert.deepStrictEqual(a.audiences, [{ audienceType: "COURSE", targetId: 5 }]);
    assert.strictEqual(a.createdBy, 1);
    assert.ok(a.title.includes("Skills Workshop"));
    assert.ok(a.message.includes("Hall B, Kandy") && a.message.includes("Room 1, Colombo Learning Centre"));
  });

  await test("30. Saving the same venue (or other fields) sends no notification", async () => {
    const captured = stubVenueUpdate();
    const same = await courseService.updateCourse(5, { physicalVenue: " Room 1, Colombo Learning Centre " }, 1);
    const other = await courseService.updateCourse(5, { courseName: "Skills Workshop 2" }, 1);
    assert.strictEqual(captured.announcement, null);
    assert.ok(!("venueNotification" in same) && !("venueNotification" in other));
  });

  await test("31. Clearing the venue of a physical course tells students a new one will follow", async () => {
    const captured = stubVenueUpdate();
    await courseService.updateCourse(5, { physicalVenue: "" }, 1);
    assert.strictEqual(captured.updateArgs[1].physicalVenue, null);
    assert.ok(captured.announcement.message.includes("announced soon"));
  });

  await test("32. Dropping the physical format clears the venue without notifying", async () => {
    const captured = stubVenueUpdate();
    await courseService.updateCourse(5, {
      physicalVenue: "Hall B",
      deliveryOptions: [{ format: "ONLINE", mode: "GROUP", price: 400 }],
    }, 1);
    assert.strictEqual(captured.updateArgs[1].physicalVenue, null);
    assert.strictEqual(captured.announcement, null);
  });

  await test("33. Adding a physical format with a venue notifies students", async () => {
    const captured = stubVenueUpdate({ ...PHYSICAL_COURSE, physicalVenue: null, deliveryOptions: [{ mode: "GROUP", price: 400 }] });
    await courseService.updateCourse(5, {
      physicalVenue: "Hall B",
      deliveryOptions: [{ mode: "GROUP", price: 400 }, { format: "PHYSICAL", mode: "GROUP", price: 700 }],
    }, 1);
    assert.strictEqual(captured.updateArgs[1].physicalVenue, "Hall B");
    assert.ok(captured.announcement, "students hear about the new venue");
  });

  await test("34. A failed notification does not undo the saved venue", async () => {
    const captured = stubVenueUpdate();
    announcementRepository.createAnnouncementWithRecipients = async () => {
      throw new Error("db down");
    };
    const originalError = console.error;
    console.error = () => {};
    let result;
    try {
      result = await courseService.updateCourse(5, { physicalVenue: "Hall B" }, 1);
    } finally {
      console.error = originalError;
    }
    assert.strictEqual(captured.updateArgs[1].physicalVenue, "Hall B", "the update still ran");
    assert.strictEqual(result.venueNotification.notified, false);
    assert.ok(result.venueNotification.error);
  });

  await test("35. With no enrolled students the venue saves and nothing is sent", async () => {
    const captured = stubVenueUpdate(PHYSICAL_COURSE, []);
    const result = await courseService.updateCourse(5, { physicalVenue: "Hall B" }, 1);
    assert.strictEqual(captured.announcement, null);
    assert.deepStrictEqual(result.venueNotification, { notified: false, recipientCount: 0 });
  });

  // -------------------------------------------------------------------------
  // Routing: public routes need no login, admin routes do
  // -------------------------------------------------------------------------
  await test("25. Public routes answer without a token; admin share routes demand one", async () => {
    courseRepository.getPublicFreeCourses = async () => [];
    courseRepository.getCourseSharingInfo = async () => ({ ...FREE_COURSE, coverImageKey: "course-covers/c.png" });
    storageService.getSignedDownloadUrl = async () => "https://signed.example.com/c.png";

    const app = require("../src/app");
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const base = `http://localhost:${server.address().port}`;
    try {
      const list = await fetch(`${base}/api/public/free-courses`);
      assert.strictEqual(list.status, 200, "public list");

      const cover = await fetch(`${base}/api/public/courses/9/cover`, { redirect: "manual" });
      assert.strictEqual(cover.status, 302, "cover redirects");
      assert.strictEqual(cover.headers.get("location"), "https://signed.example.com/c.png");

      const share = await fetch(`${base}/api/courses/9/free-share`);
      assert.strictEqual(share.status, 401, "share details need a login");

      const notify = await fetch(`${base}/api/courses/9/free-share/notify`, { method: "POST" });
      assert.strictEqual(notify.status, 401, "notify needs a login");

      const upload = await fetch(`${base}/api/courses/9/cover`, { method: "PUT" });
      assert.strictEqual(upload.status, 401, "cover upload needs a login");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  restoreStubs();

  console.log("\n" + "=".repeat(80));
  console.log(`COURSE FORMATS / FREE / COVER TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");

  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  restoreStubs();
  console.error("Test runner crashed:", error);
  process.exit(1);
});
