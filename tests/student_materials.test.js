/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * LMS-MAT-06: student access to course materials.
 *
 * Runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon.
 * ZERO operations to Cloudflare R2.
 */

const assert = require("assert");

// Prevent src/config/db.js from instantiating a client or connecting anywhere
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = {
  id: dbModulePath,
  filename: dbModulePath,
  loaded: true,
  exports: {
    student: { findUnique: async ({ where }) => ({ studentId: where.studentId || 100 }) },
  },
};

const studentMaterialRepository = require("../src/repositories/studentMaterial.repository");
const storageService = require("../src/services/storage.service");
const paymentAccessService = require("../src/services/paymentAccess.service");
const studentMaterialService = require("../src/services/studentMaterial.service");

const originalRepo = { ...studentMaterialRepository };
const originalStorage = { ...storageService };
const originalPayment = { ...paymentAccessService };

// ---------------------------------------------------------------------------
// Fixture: student 100 is enrolled in batches 10 and 11 (course 1).
// Batch 20 (course 2) belongs to somebody else.
// ---------------------------------------------------------------------------
const STUDENT_BATCHES = [10, 11];
// The student's team in each of those batches
const STUDENT_ENROLLMENTS = STUDENT_BATCHES.map((batchId) => ({ batchId, team: "ONLINE_GROUP" }));

const MATERIALS = [
  { materialId: 1, title: "Statistics Notes", materialType: "PDF", category: "SHORT_NOTE", weekNumber: 1, batchId: 10, moduleId: 1, status: "ACTIVE", visibility: "VISIBLE", deadlineAt: null, allowDownload: true, fileUrl: "https://cdn.test/materials/statistics.pdf", fileName: "statistics.pdf", uploadedAt: new Date("2026-01-01") },
  { materialId: 2, title: "Summary", materialType: "DOCUMENT", category: "SUMMARY", weekNumber: 2, batchId: 11, moduleId: 2, status: "ACTIVE", visibility: "VISIBLE", deadlineAt: null, allowDownload: false, fileUrl: "https://cdn.test/materials/nice.docx", fileName: "nice.docx", uploadedAt: new Date("2026-01-02") },
  { materialId: 3, title: "Guideline Link", materialType: "LINK", category: "GUIDELINE", weekNumber: 1, batchId: 10, moduleId: 1, status: "ACTIVE", visibility: "VISIBLE", deadlineAt: null, allowDownload: true, fileUrl: "https://example.org/guide", fileName: null, uploadedAt: new Date("2026-01-03") },
  { materialId: 4, title: "Typed Summary", materialType: "TEXT", category: "OTHER", weekNumber: null, batchId: 10, moduleId: 1, status: "ACTIVE", visibility: "VISIBLE", deadlineAt: null, allowDownload: true, fileUrl: "https://cdn.test/materials/typed.pdf", textContent: "point one", fileName: "typed.pdf", uploadedAt: new Date("2026-01-04") },
  // Not reachable by this student
  { materialId: 90, title: "Other Course Notes", materialType: "PDF", category: "OTHER", batchId: 20, moduleId: 9, status: "ACTIVE", visibility: "VISIBLE", deadlineAt: null, allowDownload: true, fileUrl: "https://cdn.test/materials/other.pdf", fileName: "other.pdf", uploadedAt: new Date("2026-01-05") },
  { materialId: 91, title: "Hidden Notes", materialType: "PDF", category: "OTHER", batchId: 10, moduleId: 1, status: "ACTIVE", visibility: "HIDDEN", deadlineAt: null, allowDownload: true, fileUrl: "https://cdn.test/materials/hidden.pdf", fileName: "hidden.pdf", uploadedAt: new Date("2026-01-06") },
  { materialId: 92, title: "Archived Notes", materialType: "PDF", category: "OTHER", batchId: 10, moduleId: 1, status: "INACTIVE", visibility: "VISIBLE", deadlineAt: null, allowDownload: true, fileUrl: "https://cdn.test/materials/archived.pdf", fileName: "archived.pdf", uploadedAt: new Date("2026-01-07") },
  { materialId: 93, title: "Expired Notes", materialType: "PDF", category: "OTHER", batchId: 10, moduleId: 1, status: "ACTIVE", visibility: "VISIBLE", deadlineAt: new Date("2020-01-01"), allowDownload: true, fileUrl: "https://cdn.test/materials/expired.pdf", fileName: "expired.pdf", uploadedAt: new Date("2026-01-08") },
  // A recording: must never appear in the materials feature
  { materialId: 94, title: "Lecture Recording", materialType: "VIDEO", category: "LECTURE_MATERIAL", batchId: 10, moduleId: 1, status: "ACTIVE", visibility: "VISIBLE", deadlineAt: null, allowDownload: true, fileUrl: "https://cdn.test/materials/lecture.mp4", fileName: "lecture.mp4", uploadedAt: new Date("2026-01-09") },
];

/** Apply the real where-clause against the fixture, the way Prisma would. */
function applyWhere(rows, where) {
  return rows.filter((m) => {
    if (where.materialType?.in && !where.materialType.in.includes(m.materialType)) return false;
    if (typeof where.materialType === "string" && where.materialType !== m.materialType) return false;
    if (where.status && m.status !== where.status) return false;
    if (where.visibility && m.visibility !== where.visibility) return false;
    if (where.batchId?.in && !where.batchId.in.includes(m.batchId)) return false;
    if (typeof where.batchId === "number" && where.batchId !== m.batchId) return false;
    if (where.moduleId && m.moduleId !== where.moduleId) return false;
    if (where.category && m.category !== where.category) return false;
    if ("weekNumber" in where) {
      const want = where.weekNumber;
      const got = m.weekNumber ?? null;
      if (want === null ? got !== null : got !== want) return false;
    }
    if (where.OR) {
      const now = new Date();
      const ok = m.deadlineAt === null || new Date(m.deadlineAt) > now;
      if (!ok) return false;
    }
    if (where.title?.contains) {
      if (!m.title.toLowerCase().includes(where.title.contains.toLowerCase())) return false;
    }
    // Team rule: per batch, an everyone-material or one aimed at the student's team
    if (Array.isArray(where.AND)) {
      const audience = m.audienceTeams || [];
      for (const clause of where.AND) {
        if (!clause.OR) continue;
        const ok = clause.OR.some((scope) => {
          if (scope.batchId !== m.batchId) return false;
          if (scope.audienceTeams?.isEmpty) return audience.length === 0;
          return scope.OR.some((alt) =>
            alt.audienceTeams.isEmpty ? audience.length === 0 : audience.includes(alt.audienceTeams.has)
          );
        });
        if (!ok) return false;
      }
    }
    return true;
  });
}

/**
 * Apply the service's orderBy the way Postgres would, so an ordering
 * regression fails here rather than in a student's browser.
 */
function applySort(rows, orderBy) {
  if (!Array.isArray(orderBy)) return rows;

  return [...rows].sort((a, b) => {
    for (const clause of orderBy) {
      const [field, spec] = Object.entries(clause)[0];
      const direction = typeof spec === "string" ? spec : spec.sort;
      const nulls = typeof spec === "string" ? "first" : spec.nulls || "first";

      const av = a[field] ?? null;
      const bv = b[field] ?? null;
      if (av === null && bv === null) continue;
      if (av === null) return nulls === "last" ? 1 : -1;
      if (bv === null) return nulls === "last" ? -1 : 1;
      if (av < bv) return direction === "desc" ? 1 : -1;
      if (av > bv) return direction === "desc" ? -1 : 1;
    }
    return 0;
  });
}

function decorate(m) {
  return {
    ...m,
    weekNumber: m.weekNumber ?? null,
    module: { moduleId: m.moduleId, moduleName: `Module ${m.moduleId}`, moduleOrder: 1, courseId: 1 },
    batch: {
      batchId: m.batchId,
      batchName: `Batch ${m.batchId}`,
      courseId: m.batchId === 20 ? 2 : 1,
      course: { courseId: m.batchId === 20 ? 2 : 1, courseName: "Exam Prep" },
    },
  };
}

let signedCalls = [];

function installStubs() {
  studentMaterialRepository.accessibleBatchIds = async () => STUDENT_BATCHES;
  studentMaterialRepository.accessibleEnrollments = async () => STUDENT_ENROLLMENTS;

  studentMaterialRepository.getStudentMaterials = async ({ where, skip = 0, take = 20, orderBy }) => {
    const matched = applySort(applyWhere(MATERIALS, where), orderBy);
    return { total: matched.length, materials: matched.slice(skip, skip + take).map(decorate) };
  };

  studentMaterialRepository.getWeekSummary = async (where) => {
    const counts = new Map();
    applyWhere(MATERIALS, where).forEach((m) => {
      const key = m.weekNumber ?? null;
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    return Array.from(counts.entries())
      .map(([weekNumber, count]) => ({ weekNumber, count }))
      .sort((a, b) => {
        if (a.weekNumber === null) return 1;
        if (b.weekNumber === null) return -1;
        return a.weekNumber - b.weekNumber;
      });
  };

  studentMaterialRepository.getBatchMaterialCounts = async (where) => {
    const counts = new Map();
    applyWhere(MATERIALS, where).forEach((m) => {
      counts.set(m.batchId, (counts.get(m.batchId) || 0) + 1);
    });
    return counts;
  };

  studentMaterialRepository.getStudentMaterialById = async (materialId, visibleWhere) => {
    const matched = applyWhere(MATERIALS, visibleWhere).find((m) => m.materialId === materialId);
    return matched ? decorate(matched) : null;
  };

  studentMaterialRepository.getEnrolledCourses = async () => [
    { batchId: 10, batchName: "Batch 10", course: { courseId: 1, courseName: "Exam Prep", durationWeeks: 12 } },
    { batchId: 11, batchName: "Batch 11", course: { courseId: 1, courseName: "Exam Prep", durationWeeks: 12 } },
  ];

  studentMaterialRepository.getProgressMap = async () => new Map();
  studentMaterialRepository.upsertProgress = async (s, m, d) => ({ studentId: s, materialId: m, ...d });

  storageService.extractKeyFromUrl = (url) => (url.includes("/materials/") ? "materials/x" : null);
  storageService.getSignedDownloadUrl = async (args) => {
    signedCalls.push(args);
    return "https://cdn.test/signed?token=abc";
  };

  paymentAccessService.evaluateStudentAccess = async () => ({ hasOverduePayment: false });
  paymentAccessService.checkMaterialAccess = () => ({ isAccessible: true, lockReason: null });
}

function restoreStubs() {
  Object.assign(studentMaterialRepository, originalRepo);
  Object.assign(storageService, originalStorage);
  Object.assign(paymentAccessService, originalPayment);
}

const STUDENT_REQ = (query = {}, params = {}, body = {}) => ({
  user: { role: "STUDENT", userId: 1000, studentId: 100 },
  query,
  params,
  body,
});

let passed = 0;
let failed = 0;

async function test(name, fn) {
  signedCalls = [];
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

async function expectRejection(fn, fragment) {
  try {
    await fn();
  } catch (error) {
    assert.ok(
      error.message.toLowerCase().includes(fragment.toLowerCase()),
      `expected "${fragment}", got "${error.message}"`
    );
    return error;
  }
  throw new Error(`expected rejection containing "${fragment}"`);
}

async function run() {
  console.log("\n" + "=".repeat(80));
  console.log("LMS-MAT-06 STUDENT MATERIALS — IN-MEMORY TESTS");
  console.log("=".repeat(80) + "\n");

  installStubs();

  await test("1. A student sees only materials from their own batches", async () => {
    const { materials } = await studentMaterialService.listMaterials(STUDENT_REQ());
    const ids = materials.map((m) => m.materialId);
    assert.ok(!ids.includes(90), "another batch's material must not appear");
    assert.deepStrictEqual(ids.sort((a, b) => a - b), [1, 2, 3, 4]);
  });

  await test("2. VIDEO recordings never appear among materials", async () => {
    const { materials } = await studentMaterialService.listMaterials(STUDENT_REQ());
    assert.ok(!materials.some((m) => m.materialType === "VIDEO"));
    assert.ok(!materials.some((m) => m.materialId === 94));
  });

  await test("3. HIDDEN materials are not listed", async () => {
    const { materials } = await studentMaterialService.listMaterials(STUDENT_REQ());
    assert.ok(!materials.some((m) => m.materialId === 91));
  });

  await test("4. INACTIVE materials are not listed", async () => {
    const { materials } = await studentMaterialService.listMaterials(STUDENT_REQ());
    assert.ok(!materials.some((m) => m.materialId === 92));
  });

  await test("5. Materials past their deadline are not listed", async () => {
    const { materials } = await studentMaterialService.listMaterials(STUDENT_REQ());
    assert.ok(!materials.some((m) => m.materialId === 93));
  });

  await test("6. A managed file never exposes its storage URL", async () => {
    const { materials } = await studentMaterialService.listMaterials(STUDENT_REQ());
    const pdf = materials.find((m) => m.materialId === 1);
    assert.strictEqual(pdf.externalUrl, null, "no raw URL for managed files");
    assert.ok(pdf.downloadPath.includes("/api/students/materials/1/download"));
  });

  await test("7. LINK materials expose their external URL directly", async () => {
    const { materials } = await studentMaterialService.listMaterials(STUDENT_REQ());
    const link = materials.find((m) => m.materialId === 3);
    assert.strictEqual(link.externalUrl, "https://example.org/guide");
    assert.strictEqual(link.downloadPath, null);
  });

  await test("8. allowDownload=false yields no download path", async () => {
    const { materials } = await studentMaterialService.listMaterials(STUDENT_REQ());
    const doc = materials.find((m) => m.materialId === 2);
    assert.strictEqual(doc.allowDownload, false);
    assert.strictEqual(doc.downloadPath, null);
  });

  await test("9. TEXT materials carry their body inline", async () => {
    const { materials } = await studentMaterialService.listMaterials(STUDENT_REQ());
    const text = materials.find((m) => m.materialId === 4);
    assert.strictEqual(text.textContent, "point one");
  });

  await test("10. The student's own courses are returned for grouping", async () => {
    const { courses } = await studentMaterialService.listMaterials(STUDENT_REQ());
    assert.strictEqual(courses.length, 1);
    assert.strictEqual(courses[0].batches.length, 2);
  });

  await test("11. A category filter narrows the list", async () => {
    const { materials } = await studentMaterialService.listMaterials(
      STUDENT_REQ({ category: "SHORT_NOTE" })
    );
    assert.strictEqual(materials.length, 1);
    assert.strictEqual(materials[0].materialId, 1);
  });

  await test("12. An invalid category is rejected", async () => {
    await expectRejection(
      () => studentMaterialService.listMaterials(STUDENT_REQ({ category: "NONSENSE" })),
      "invalid category"
    );
  });

  await test("13. materialType=VIDEO is rejected as a filter", async () => {
    await expectRejection(
      () => studentMaterialService.listMaterials(STUDENT_REQ({ materialType: "VIDEO" })),
      "invalid materialtype"
    );
  });

  await test("14. Filtering by a batch the student is not in returns nothing", async () => {
    const { materials } = await studentMaterialService.listMaterials(STUDENT_REQ({ batchId: 20 }));
    assert.strictEqual(materials.length, 0, "must not widen access");
  });

  await test("15. Fetching another batch's material answers 404, not 403", async () => {
    const error = await expectRejection(
      () => studentMaterialService.getMaterial(STUDENT_REQ({}, { materialId: 90 })),
      "material not found"
    );
    assert.strictEqual(error.statusCode, 404, "existence must not be revealed");
  });

  await test("16. Fetching a recording by id answers 404", async () => {
    await expectRejection(
      () => studentMaterialService.getMaterial(STUDENT_REQ({}, { materialId: 94 })),
      "material not found"
    );
  });

  await test("17. Download returns a short-lived signed URL, not the stored one", async () => {
    const url = await studentMaterialService.getDownloadUrl(STUDENT_REQ({}, { materialId: 1 }));
    assert.strictEqual(url, "https://cdn.test/signed?token=abc");
    assert.strictEqual(signedCalls.length, 1);
  });

  await test("18. Downloading another batch's material is refused", async () => {
    await expectRejection(
      () => studentMaterialService.getDownloadUrl(STUDENT_REQ({}, { materialId: 90 })),
      "material not found"
    );
  });

  await test("19. Downloading is refused when allowDownload is false", async () => {
    await expectRejection(
      () => studentMaterialService.getDownloadUrl(STUDENT_REQ({}, { materialId: 2 })),
      "disabled by the administrator"
    );
  });

  await test("20. A payment-locked material cannot be downloaded", async () => {
    paymentAccessService.checkMaterialAccess = () => ({
      isAccessible: false,
      lockReason: "PAYMENT_OVERDUE",
    });
    await expectRejection(
      () => studentMaterialService.getDownloadUrl(STUDENT_REQ({}, { materialId: 1 })),
      "installment payment is pending"
    );
    paymentAccessService.checkMaterialAccess = () => ({ isAccessible: true, lockReason: null });
  });

  await test("21. Marking a foreign material as opened is refused", async () => {
    await expectRejection(
      () => studentMaterialService.markOpened(STUDENT_REQ({}, { materialId: 90 })),
      "material not found"
    );
  });

  await test("22. Marking an accessible material as opened succeeds", async () => {
    const row = await studentMaterialService.markOpened(STUDENT_REQ({}, { materialId: 1 }));
    assert.strictEqual(row.materialId, 1);
    assert.strictEqual(row.isCompleted, true);
  });

  await test("23. A caller with no student account is refused", async () => {
    await expectRejection(
      () => studentMaterialService.listMaterials({ user: null, query: {}, params: {} }),
      "student account is required"
    );
  });

  await test("24. Materials come back week by week, oldest first", async () => {
    const result = await studentMaterialService.listMaterials(STUDENT_REQ());
    const order = result.materials.map((m) => [m.weekNumber, m.materialId]);
    assert.deepStrictEqual(
      order,
      [[1, 1], [1, 3], [2, 2], [null, 4]],
      `Expected week-then-oldest order, got ${JSON.stringify(order)}`
    );
  });

  await test("25. A week filter narrows the list to that week", async () => {
    const result = await studentMaterialService.listMaterials(STUDENT_REQ({ weekNumber: 1 }));
    assert.deepStrictEqual(result.materials.map((m) => m.materialId), [1, 3]);
  });

  await test("26. weekNumber=none returns only the unfiled materials", async () => {
    const result = await studentMaterialService.listMaterials(STUDENT_REQ({ weekNumber: "none" }));
    assert.deepStrictEqual(result.materials.map((m) => m.materialId), [4]);
    assert.strictEqual(result.materials[0].weekNumber, null);
  });

  await test("27. An invalid week is rejected", async () => {
    await expectRejection(
      () => studentMaterialService.listMaterials(STUDENT_REQ({ weekNumber: "0" })),
      "weekNumber"
    );
  });

  await test("28. The week rail lists every week that holds something", async () => {
    const result = await studentMaterialService.listMaterials(STUDENT_REQ());
    assert.deepStrictEqual(result.weeks, [
      { weekNumber: 1, count: 2 },
      { weekNumber: 2, count: 1 },
      { weekNumber: null, count: 1 },
    ]);
  });

  await test("29. Selecting a week leaves the week rail intact", async () => {
    // The rail is how a student moves between weeks: narrowing it to the week
    // already open would strand them there.
    const result = await studentMaterialService.listMaterials(STUDENT_REQ({ weekNumber: 1 }));
    assert.deepStrictEqual(result.weeks, [
      { weekNumber: 1, count: 2 },
      { weekNumber: 2, count: 1 },
      { weekNumber: null, count: 1 },
    ]);
  });

  await test("30. Courses carry a material count and duration for the picker", async () => {
    const result = await studentMaterialService.listMaterials(STUDENT_REQ());
    assert.strictEqual(result.courses.length, 1);
    assert.strictEqual(result.courses[0].courseId, 1);
    assert.strictEqual(result.courses[0].durationWeeks, 12);
    assert.strictEqual(result.courses[0].materialCount, 4);
  });

  await test("31. A course's count survives another course being selected", async () => {
    // The picker stays complete while one course is open.
    const result = await studentMaterialService.listMaterials(STUDENT_REQ({ courseId: 1 }));
    assert.strictEqual(result.courses[0].materialCount, 4);
  });
  await test("32. A payment lock withholds a TEXT material's body", async () => {
    // The body IS the material for a typed summary: withholding only the
    // download would leave it fully readable.
    paymentAccessService.checkMaterialAccess = () => ({
      isAccessible: false,
      lockReason: "PAYMENT_OVERDUE",
    });
    const result = await studentMaterialService.listMaterials(STUDENT_REQ());
    const text = result.materials.find((m) => m.materialType === "TEXT");
    assert.ok(text, "expected a TEXT material in the fixture");
    assert.strictEqual(text.isPaymentLocked, true);
    assert.strictEqual(text.textContent, null, "TEXT body leaked past the payment lock");
    paymentAccessService.checkMaterialAccess = () => ({ isAccessible: true, lockReason: null });
  });

  await test("33. A payment lock withholds a LINK material's URL", async () => {
    paymentAccessService.checkMaterialAccess = () => ({
      isAccessible: false,
      lockReason: "PAYMENT_OVERDUE",
    });
    const result = await studentMaterialService.listMaterials(STUDENT_REQ());
    const link = result.materials.find((m) => m.materialType === "LINK");
    assert.ok(link, "expected a LINK material in the fixture");
    assert.strictEqual(link.isPaymentLocked, true);
    assert.strictEqual(link.externalUrl, null, "LINK URL leaked past the payment lock");
    paymentAccessService.checkMaterialAccess = () => ({ isAccessible: true, lockReason: null });
  });

  await test("34. A payment lock leaves no material with any content", async () => {
    // The whole list, every format: nothing openable, fetchable or readable.
    paymentAccessService.checkMaterialAccess = () => ({
      isAccessible: false,
      lockReason: "PAYMENT_OVERDUE",
    });
    const result = await studentMaterialService.listMaterials(STUDENT_REQ());
    assert.ok(result.materials.length > 0, "expected materials to check");
    result.materials.forEach((m) => {
      assert.strictEqual(m.isPaymentLocked, true, `${m.title} was not flagged as locked`);
      assert.strictEqual(m.downloadPath, null, `${m.title} leaked a download path`);
      assert.strictEqual(m.externalUrl, null, `${m.title} leaked an external URL`);
      assert.strictEqual(m.textContent, null, `${m.title} leaked its body`);
      assert.strictEqual(m.allowDownload, false, `${m.title} still reported downloads allowed`);
    });
    paymentAccessService.checkMaterialAccess = () => ({ isAccessible: true, lockReason: null });
  });

  await test("35. Fetching one locked material by id withholds its content too", async () => {
    // The single-material route must not be a way around the list route.
    paymentAccessService.checkMaterialAccess = () => ({
      isAccessible: false,
      lockReason: "PAYMENT_OVERDUE",
    });
    const text = await studentMaterialService.getMaterial(STUDENT_REQ({}, { materialId: 4 }));
    assert.strictEqual(text.textContent, null, "TEXT body leaked from the by-id route");
    const link = await studentMaterialService.getMaterial(STUDENT_REQ({}, { materialId: 3 }));
    assert.strictEqual(link.externalUrl, null, "LINK URL leaked from the by-id route");
    paymentAccessService.checkMaterialAccess = () => ({ isAccessible: true, lockReason: null });
  });

  await test("36. A locked material cannot be marked as opened", async () => {
    paymentAccessService.checkMaterialAccess = () => ({
      isAccessible: false,
      lockReason: "PAYMENT_OVERDUE",
    });
    await expectRejection(
      () => studentMaterialService.markOpened(STUDENT_REQ({}, { materialId: 1 })),
      "installment payment is pending"
    );
    paymentAccessService.checkMaterialAccess = () => ({ isAccessible: true, lockReason: null });
  });

  await test("37. Once paid, the same materials hand back their content again", async () => {
    // The lock must be a gate, not a one-way deletion.
    const result = await studentMaterialService.listMaterials(STUDENT_REQ());
    const text = result.materials.find((m) => m.materialType === "TEXT");
    const link = result.materials.find((m) => m.materialType === "LINK");
    const pdf = result.materials.find((m) => m.materialType === "PDF");
    assert.strictEqual(text.textContent, "point one");
    assert.strictEqual(link.externalUrl, "https://example.org/guide");
    assert.ok(pdf.downloadPath, "an unlocked PDF should offer a download path");
    result.materials.forEach((m) => assert.strictEqual(m.isPaymentLocked, false));
  });
  restoreStubs();

  console.log("\n" + "=".repeat(80));
  console.log(`STUDENT MATERIALS TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");

  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  restoreStubs();
  console.error("Test runner crashed:", error);
  process.exit(1);
});
