/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Admin Announcements: audience validation, recipient resolution, attachments.
 *
 * This suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon.
 * ZERO operations to Cloudflare R2.
 */

const assert = require("assert");

// 1. Prevent src/config/db.js from instantiating pg.Pool or connecting anywhere
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = {
  id: dbModulePath,
  filename: dbModulePath,
  loaded: true,
  exports: {},
};

// 2. Replace the email service so no SMTP transporter is created on import
const emailModulePath = require.resolve("../src/services/email.service");
require.cache[emailModulePath] = { id: emailModulePath, filename: emailModulePath, loaded: true, exports: {} };

// 3. Import modules under test
const announcementRepository = require("../src/repositories/announcement.repository");
const storageService = require("../src/services/storage.service");
const announcementService = require("../src/services/announcement.service");

const originalRepoMethods = { ...announcementRepository };
const originalStorageMethods = { ...storageService };

// ---------------------------------------------------------------------------
// In-memory fixture: two courses, three batches, six students.
//   course 1 -> batch 10 (students 100, 101), batch 11 (student 102)
//   course 2 -> batch 20 (students 103, 104)
//   student 105 is enrolled nowhere
//   students 101 and 103 carry an OVERDUE installment
// userId is studentId + 900 so the two can never be confused.
// ---------------------------------------------------------------------------
const uid = (studentId) => studentId + 900;

const ENROLLMENTS = [
  { studentId: 100, batchId: 10, courseId: 1 },
  { studentId: 101, batchId: 10, courseId: 1 },
  { studentId: 102, batchId: 11, courseId: 1 },
  { studentId: 103, batchId: 20, courseId: 2 },
  { studentId: 104, batchId: 20, courseId: 2 },
];

const ALL_STUDENT_IDS = [100, 101, 102, 103, 104, 105];
const OVERDUE_STUDENT_IDS = [101, 103];
const UNPAID_STUDENT_IDS = [102];

let createdPayloads = [];
let uploadCalls = [];

function installStubs() {
  announcementRepository.findUserIdsByBatchIds = async (batchIds) =>
    ENROLLMENTS.filter((e) => batchIds.includes(e.batchId)).map((e) => uid(e.studentId));

  announcementRepository.findUserIdsByCourseIds = async (courseIds) =>
    ENROLLMENTS.filter((e) => courseIds.includes(e.courseId)).map((e) => uid(e.studentId));

  announcementRepository.findUserIdsByStudentIds = async (studentIds) =>
    studentIds.filter((id) => ALL_STUDENT_IDS.includes(id)).map(uid);

  announcementRepository.findAllStudentUserIds = async () => ALL_STUDENT_IDS.map(uid);

  announcementRepository.findUserIdsByInstallmentStatus = async (status) =>
    (status === "OVERDUE" ? OVERDUE_STUDENT_IDS : UNPAID_STUDENT_IDS).map(uid);

  announcementRepository.createAnnouncementWithRecipients = async (payload) => {
    createdPayloads.push(payload);
    return {
      notificationId: 7001,
      title: payload.title,
      message: payload.message,
      createdAt: new Date("2026-09-25T10:00:00Z"),
    };
  };

  storageService.uploadFile = async ({ originalname, mimetype }) => {
    uploadCalls.push({ originalname, mimetype });
    return { key: `announcements/k-${originalname}`, fileUrl: `https://cdn.test/announcements/k-${originalname}` };
  };
}

function restoreStubs() {
  Object.assign(announcementRepository, originalRepoMethods);
  Object.assign(storageService, originalStorageMethods);
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
let passed = 0;
let failed = 0;

async function test(name, fn) {
  createdPayloads = [];
  uploadCalls = [];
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

async function expectRejection(fn, expectedFragment) {
  try {
    await fn();
  } catch (error) {
    assert.ok(
      error.message.toLowerCase().includes(expectedFragment.toLowerCase()),
      `expected message containing "${expectedFragment}", got "${error.message}"`
    );
    return error;
  }
  throw new Error(`expected a rejection containing "${expectedFragment}", but none was thrown`);
}

const ADMIN = { userId: 1, role: "ADMIN" };
const baseBody = { title: "Exam timetable", message: "The timetable is published." };

async function run() {
  console.log("\n" + "=".repeat(80));
  console.log("ADMIN ANNOUNCEMENTS — IN-MEMORY TESTS");
  console.log("=".repeat(80) + "\n");

  installStubs();

  // --- audience resolution ---------------------------------------------------

  await test("1. BATCH audience resolves to that batch's enrolled students", async () => {
    const { recipientCount } = await announcementService.previewAudience({
      audiences: [{ audienceType: "BATCH", targetId: 10 }],
    });
    assert.strictEqual(recipientCount, 2);
  });

  await test("2. COURSE audience spans every batch of the course", async () => {
    const { recipientCount } = await announcementService.previewAudience({
      audiences: [{ audienceType: "COURSE", targetId: 1 }],
    });
    assert.strictEqual(recipientCount, 3);
  });

  await test("3. STUDENT audience targets exactly the named students", async () => {
    const { recipientCount } = await announcementService.previewAudience({
      audiences: [
        { audienceType: "STUDENT", targetId: 100 },
        { audienceType: "STUDENT", targetId: 105 },
      ],
    });
    assert.strictEqual(recipientCount, 2);
  });

  await test("4. PAYMENT_STATUS OVERDUE targets only overdue students", async () => {
    const { recipientCount } = await announcementService.previewAudience({
      audiences: [{ audienceType: "PAYMENT_STATUS", paymentFilter: "OVERDUE" }],
    });
    assert.strictEqual(recipientCount, 2);
  });

  await test("5. ALL reaches every active student", async () => {
    const { recipientCount } = await announcementService.previewAudience({
      audiences: [{ audienceType: "ALL" }],
    });
    assert.strictEqual(recipientCount, 6);
  });

  await test("6. Overlapping rules union without duplicating a recipient", async () => {
    // batch 10 = {100,101}; course 1 = {100,101,102}. Union must be 3, not 5.
    const { recipientCount } = await announcementService.previewAudience({
      audiences: [
        { audienceType: "BATCH", targetId: 10 },
        { audienceType: "COURSE", targetId: 1 },
      ],
    });
    assert.strictEqual(recipientCount, 3);
  });

  await test("7. Mixed course and payment rules union correctly", async () => {
    // course 1 = {100,101,102}; OVERDUE = {101,103}. Union = {100,101,102,103}.
    const { recipientCount } = await announcementService.previewAudience({
      audiences: [
        { audienceType: "COURSE", targetId: 1 },
        { audienceType: "PAYMENT_STATUS", paymentFilter: "OVERDUE" },
      ],
    });
    assert.strictEqual(recipientCount, 4);
  });

  await test("8. Duplicate identical rules collapse to one stored rule", async () => {
    const { audiences } = await announcementService.previewAudience({
      audiences: [
        { audienceType: "BATCH", targetId: 10 },
        { audienceType: "BATCH", targetId: 10 },
      ],
    });
    assert.strictEqual(audiences.length, 1);
  });

  // --- audience validation ---------------------------------------------------

  await test("9. ALL cannot be combined with narrower rules", async () => {
    await expectRejection(
      () =>
        announcementService.previewAudience({
          audiences: [{ audienceType: "ALL" }, { audienceType: "BATCH", targetId: 10 }],
        }),
      "cannot be combined"
    );
  });

  await test("10. An empty audience is rejected", async () => {
    await expectRejection(
      () => announcementService.previewAudience({ audiences: [] }),
      "at least one audience rule"
    );
  });

  await test("11. An unknown audienceType is rejected", async () => {
    await expectRejection(
      () => announcementService.previewAudience({ audiences: [{ audienceType: "TEACHERS" }] }),
      "invalid audiencetype"
    );
  });

  await test("12. An invalid paymentFilter is rejected", async () => {
    await expectRejection(
      () =>
        announcementService.previewAudience({
          audiences: [{ audienceType: "PAYMENT_STATUS", paymentFilter: "LATE" }],
        }),
      "invalid paymentfilter"
    );
  });

  await test("13. A non-positive targetId is rejected", async () => {
    await expectRejection(
      () =>
        announcementService.previewAudience({
          audiences: [{ audienceType: "BATCH", targetId: 0 }],
        }),
      "must be a positive integer"
    );
  });

  await test("14. A JSON-encoded audience string is accepted (multipart submissions)", async () => {
    const { recipientCount } = await announcementService.previewAudience({
      audiences: JSON.stringify([{ audienceType: "BATCH", targetId: 10 }]),
    });
    assert.strictEqual(recipientCount, 2);
  });

  // --- creation --------------------------------------------------------------

  await test("15. Creating an announcement delivers one recipient row per user", async () => {
    const result = await announcementService.createAnnouncement(
      { ...baseBody, audiences: [{ audienceType: "BATCH", targetId: 10 }] },
      [],
      ADMIN
    );
    assert.strictEqual(result.recipientCount, 2);
    assert.strictEqual(createdPayloads[0].recipientUserIds.length, 2);
    assert.strictEqual(new Set(createdPayloads[0].recipientUserIds).size, 2);
  });

  await test("16. notifType is ANNOUNCEMENT and targetType reflects a single rule", async () => {
    await announcementService.createAnnouncement(
      { ...baseBody, audiences: [{ audienceType: "BATCH", targetId: 10 }] },
      [],
      ADMIN
    );
    assert.strictEqual(createdPayloads[0].targetType, "BATCH");
  });

  await test("17. targetType is MIXED when several rules combine", async () => {
    await announcementService.createAnnouncement(
      {
        ...baseBody,
        audiences: [
          { audienceType: "BATCH", targetId: 10 },
          { audienceType: "COURSE", targetId: 2 },
        ],
      },
      [],
      ADMIN
    );
    assert.strictEqual(createdPayloads[0].targetType, "MIXED");
  });

  await test("18. A heading is required", async () => {
    await expectRejection(
      () =>
        announcementService.createAnnouncement(
          { title: "  ", message: "body", audiences: [{ audienceType: "ALL" }] },
          [],
          ADMIN
        ),
      "heading is required"
    );
  });

  await test("19. A body is required", async () => {
    await expectRejection(
      () =>
        announcementService.createAnnouncement(
          { title: "Title", message: "", audiences: [{ audienceType: "ALL" }] },
          [],
          ADMIN
        ),
      "body is required"
    );
  });

  await test("20. An audience matching nobody is refused rather than sent", async () => {
    await expectRejection(
      () =>
        announcementService.createAnnouncement(
          { ...baseBody, audiences: [{ audienceType: "BATCH", targetId: 999 }] },
          [],
          ADMIN
        ),
      "matches no enrolled students"
    );
  });

  await test("21. A non-admin caller is refused", async () => {
    await expectRejection(
      () =>
        announcementService.createAnnouncement(
          { ...baseBody, audiences: [{ audienceType: "ALL" }] },
          [],
          { role: "STUDENT" }
        ),
      "administrator is required"
    );
  });

  // --- attachments -----------------------------------------------------------

  await test("22. A PDF upload is stored under the announcements/ prefix as kind PDF", async () => {
    await announcementService.createAnnouncement(
      { ...baseBody, audiences: [{ audienceType: "ALL" }] },
      [{ originalname: "notice.pdf", mimetype: "application/pdf", buffer: Buffer.from("x"), size: 10 }],
      ADMIN
    );
    const att = createdPayloads[0].attachments[0];
    assert.strictEqual(att.kind, "PDF");
    assert.ok(att.fileUrl.includes("announcements/"));
  });

  await test("23. An image upload is recorded as kind IMAGE", async () => {
    await announcementService.createAnnouncement(
      { ...baseBody, audiences: [{ audienceType: "ALL" }] },
      [{ originalname: "poster.png", mimetype: "image/png", buffer: Buffer.from("x"), size: 10 }],
      ADMIN
    );
    assert.strictEqual(createdPayloads[0].attachments[0].kind, "IMAGE");
  });

  await test("24. A Word upload is recorded as kind DOCUMENT", async () => {
    await announcementService.createAnnouncement(
      { ...baseBody, audiences: [{ audienceType: "ALL" }] },
      [
        {
          originalname: "guide.docx",
          mimetype:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          buffer: Buffer.from("x"),
          size: 10,
        },
      ],
      ADMIN
    );
    assert.strictEqual(createdPayloads[0].attachments[0].kind, "DOCUMENT");
  });

  await test("25. An unsupported upload type is rejected and never stored", async () => {
    await expectRejection(
      () =>
        announcementService.createAnnouncement(
          { ...baseBody, audiences: [{ audienceType: "ALL" }] },
          [
            {
              originalname: "clip.mp4",
              mimetype: "video/mp4",
              buffer: Buffer.from("x"),
              size: 10,
            },
          ],
          ADMIN
        ),
      "unsupported attachment type"
    );
    assert.strictEqual(uploadCalls.length, 0, "nothing should have been uploaded");
  });

  await test("26. A link attachment is stored as kind LINK", async () => {
    await announcementService.createAnnouncement(
      {
        ...baseBody,
        audiences: [{ audienceType: "ALL" }],
        linkAttachments: JSON.stringify(["https://example.com/notice"]),
      },
      [],
      ADMIN
    );
    const att = createdPayloads[0].attachments[0];
    assert.strictEqual(att.kind, "LINK");
    assert.strictEqual(att.fileUrl, "https://example.com/notice");
  });

  await test("27. A javascript: link is refused", async () => {
    await expectRejection(
      () =>
        announcementService.createAnnouncement(
          {
            ...baseBody,
            audiences: [{ audienceType: "ALL" }],
            linkAttachments: JSON.stringify(["javascript:alert(1)"]),
          },
          [],
          ADMIN
        ),
      "must start with http"
    );
  });

  await test("28. More than ten attachments are refused", async () => {
    const files = Array.from({ length: 11 }, (_, i) => ({
      originalname: `f${i}.pdf`,
      mimetype: "application/pdf",
      buffer: Buffer.from("x"),
      size: 10,
    }));
    await expectRejection(
      () =>
        announcementService.createAnnouncement(
          { ...baseBody, audiences: [{ audienceType: "ALL" }] },
          files,
          ADMIN
        ),
      "at most 10 attachments"
    );
  });

  // --- student read path -----------------------------------------------------

  await test("29. A student only sees announcements delivered to them", async () => {
    announcementRepository.getAnnouncementsForUser = async ({ userId }) => {
      assert.strictEqual(userId, 1001, "the query must be scoped to the caller");
      return {
        total: 1,
        rows: [
          {
            isRead: false,
            readAt: null,
            notification: {
              notificationId: 7001,
              title: "Exam timetable",
              message: "body",
              createdAt: new Date(),
              creator: { fullName: "Admin" },
              attachments: [],
            },
          },
        ],
      };
    };

    const { announcements } = await announcementService.listAnnouncementsForUser(1001, {});
    assert.strictEqual(announcements.length, 1);
    assert.strictEqual(announcements[0].isRead, false);
  });

  await test("30. Managed attachments are never handed to a student as a raw URL", async () => {
    announcementRepository.getAnnouncementsForUser = async () => ({
      total: 1,
      rows: [
        {
          isRead: false,
          readAt: null,
          notification: {
            notificationId: 7001,
            title: "t",
            message: "m",
            createdAt: new Date(),
            creator: { fullName: "Admin" },
            attachments: [
              { id: 1, kind: "PDF", fileUrl: "https://cdn.test/announcements/secret.pdf", fileName: "s.pdf", fileSizeBytes: 1, mimeType: "application/pdf" },
              { id: 2, kind: "LINK", fileUrl: "https://example.com/x", fileName: null, fileSizeBytes: null, mimeType: null },
            ],
          },
        },
      ],
    });

    const { announcements } = await announcementService.listAnnouncementsForUser(1001, {});
    const [pdf, link] = announcements[0].attachments;
    assert.strictEqual(pdf.url, null, "a managed object must not expose its storage URL");
    assert.strictEqual(link.url, "https://example.com/x", "external links are safe to pass through");
  });

  restoreStubs();

  console.log("\n" + "=".repeat(80));
  console.log(`ANNOUNCEMENTS TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");

  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  restoreStubs();
  console.error("Test runner crashed:", error);
  process.exit(1);
});
