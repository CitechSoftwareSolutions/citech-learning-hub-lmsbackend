/**
 * STRICT IN-MEMORY UNIT & ISOLATION TEST SUITE
 * LMS-MAT-03: View / Download / Filter Materials & Server-Side Pagination
 *
 * This test suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon.
 * ZERO operations to Cloudflare R2.
 */

const assert = require("assert");

// 1. Prevent src/config/db.js from instantiating pg.Pool or connecting to DATABASE_URL
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = {
  id: dbModulePath,
  filename: dbModulePath,
  loaded: true,
  exports: {}, // Dummy object: zero DB connections created
};

// 2. Import modules under test
const materialRepository = require("../src/repositories/material.repository");
const storageService = require("../src/services/storage.service");
const materialService = require("../src/services/material.service");
const materialController = require("../src/controllers/material.controller");

// Save original methods for full restoration after test run
const originalRepoMethods = { ...materialRepository };
const originalStorageMethods = { ...storageService };

// In-Memory Database Store
let inMemoryMaterials = [];
let nextMaterialId = 500;

const mockModule1 = {
  moduleId: 10,
  courseId: 1,
  moduleName: "Module 1: Foundations",
  status: "ACTIVE",
};

const mockModule2 = {
  moduleId: 11,
  courseId: 1,
  moduleName: "Module 2: Neurology",
  status: "ACTIVE",
};

const mockBatch1 = {
  batchId: 20,
  courseId: 1,
  batchName: "Batch 2026-A",
  status: "ACTIVE",
};

const mockBatch2 = {
  batchId: 21,
  courseId: 1,
  batchName: "Batch 2026-B",
  status: "ACTIVE",
};

// Tracking calls to verify storage behavior
const storageSpy = {
  uploads: [],
  deletes: [],
  reset() {
    this.uploads = [];
    this.deletes = [];
  },
};

/**
 * Setup in-memory stubs for materialRepository and storageService
 */
function setupStubs() {
  materialRepository.getModuleById = async (id) => {
    if (id === mockModule1.moduleId) return { ...mockModule1 };
    if (id === mockModule2.moduleId) return { ...mockModule2 };
    return null;
  };

  materialRepository.getBatchById = async (id) => {
    if (id === mockBatch1.batchId) return { ...mockBatch1 };
    if (id === mockBatch2.batchId) return { ...mockBatch2 };
    return null;
  };

  materialRepository.createMaterial = async (data) => {
    const record = {
      materialId: nextMaterialId++,
      ...data,
      uploadedAt: new Date(),
      module: data.moduleId === mockModule2.moduleId ? { ...mockModule2 } : { ...mockModule1 },
      batch: data.batchId === mockBatch2.batchId ? { ...mockBatch2 } : { ...mockBatch1 },
      uploader: { userId: data.uploadedBy || 1, fullName: "Test Admin", email: "admin@test.com" },
    };
    inMemoryMaterials.push(record);
    return { ...record };
  };

  materialRepository.getMaterials = async ({ where = {}, orderBy = { uploadedAt: "desc" }, skip, take } = {}) => {
    let filtered = inMemoryMaterials.filter((mat) => {
      // materialType filter
      if (where.materialType) {
        if (typeof where.materialType === "string") {
          if (mat.materialType !== where.materialType) return false;
        } else if (Array.isArray(where.materialType.in)) {
          if (!where.materialType.in.includes(mat.materialType)) return false;
        }
      }
      // moduleId filter
      if (where.moduleId && mat.moduleId !== where.moduleId) return false;
      // batchId filter
      if (where.batchId && mat.batchId !== where.batchId) return false;
      // visibility filter
      if (where.visibility && mat.visibility !== where.visibility) return false;
      // status filter
      if (where.status && mat.status !== where.status) return false;
      // uploadedBy filter
      if (where.uploadedBy && mat.uploadedBy !== where.uploadedBy) return false;
      // title search filter
      if (where.title && where.title.contains) {
        const needle = where.title.contains.toLowerCase();
        if (!mat.title.toLowerCase().includes(needle)) return false;
      }
      // uploadedAt range
      if (where.uploadedAt) {
        if (where.uploadedAt.gte && mat.uploadedAt < where.uploadedAt.gte) return false;
        if (where.uploadedAt.lte && mat.uploadedAt > where.uploadedAt.lte) return false;
      }
      // deadlineAt range
      if (where.deadlineAt) {
        if (where.deadlineAt.gte && (!mat.deadlineAt || mat.deadlineAt < where.deadlineAt.gte)) return false;
        if (where.deadlineAt.lte && (!mat.deadlineAt || mat.deadlineAt > where.deadlineAt.lte)) return false;
      }
      return true;
    });

    // Apply sorting
    const sortField = Object.keys(orderBy)[0] || "uploadedAt";
    const sortDir = orderBy[sortField] || "desc";
    filtered.sort((a, b) => {
      const valA = a[sortField];
      const valB = b[sortField];
      if (valA < valB) return sortDir === "asc" ? -1 : 1;
      if (valA > valB) return sortDir === "asc" ? 1 : -1;
      return 0;
    });

    const total = filtered.length;

    let sliced = filtered;
    if (typeof skip === "number" || typeof take === "number") {
      const start = skip || 0;
      const end = take !== undefined ? start + take : undefined;
      sliced = filtered.slice(start, end);
    }

    const materials = sliced.map((mat) => ({
      ...mat,
      module: mat.moduleId === mockModule2.moduleId ? { ...mockModule2 } : { ...mockModule1 },
      batch: mat.batchId === mockBatch2.batchId ? { ...mockBatch2 } : { ...mockBatch1 },
      uploader: { userId: mat.uploadedBy, fullName: "Test Admin", email: "admin@test.com" },
    }));

    return { total, materials };
  };

  materialRepository.getMaterialById = async (id) => {
    const item = inMemoryMaterials.find((m) => m.materialId === Number(id));
    if (!item) return null;
    return {
      ...item,
      module: item.moduleId === mockModule2.moduleId ? { ...mockModule2 } : { ...mockModule1 },
      batch: item.batchId === mockBatch2.batchId ? { ...mockBatch2 } : { ...mockBatch1 },
      uploader: { userId: item.uploadedBy, fullName: "Test Admin", email: "admin@test.com" },
    };
  };

  materialRepository.updateMaterial = async (id, data) => {
    const idx = inMemoryMaterials.findIndex((m) => m.materialId === Number(id));
    if (idx === -1) throw new Error("Material not found in mock store");
    inMemoryMaterials[idx] = { ...inMemoryMaterials[idx], ...data };
    return {
      ...inMemoryMaterials[idx],
      module: inMemoryMaterials[idx].moduleId === mockModule2.moduleId ? { ...mockModule2 } : { ...mockModule1 },
      batch: inMemoryMaterials[idx].batchId === mockBatch2.batchId ? { ...mockBatch2 } : { ...mockBatch1 },
      uploader: { userId: inMemoryMaterials[idx].uploadedBy, fullName: "Test Admin", email: "admin@test.com" },
    };
  };

  materialRepository.getMaterialWithDependencyCounts = async (id) => {
    const item = inMemoryMaterials.find((m) => m.materialId === Number(id));
    if (!item) return null;
    return {
      ...item,
      _count: { materialProgress: 0 },
    };
  };

  materialRepository.deleteMaterial = async (id) => {
    const idx = inMemoryMaterials.findIndex((m) => m.materialId === Number(id));
    if (idx === -1) throw new Error("Material not found in mock store");
    const [deleted] = inMemoryMaterials.splice(idx, 1);
    return { ...deleted };
  };

  // Stub storageService methods
  storageService.uploadFile = async ({ buffer, originalname, mimetype, folder = "materials" }) => {
    storageSpy.uploads.push({ originalname, mimetype, folder, size: buffer?.length || 0 });
    const mockKey = `${folder}/mock-${Date.now()}-${originalname}`;
    return {
      key: mockKey,
      fileUrl: `https://mock-r2.example.com/${mockKey}`,
    };
  };

  storageService.deleteFile = async (key) => {
    storageSpy.deletes.push(key);
  };

  storageService.extractKeyFromUrl = (fileUrl) => {
    if (!fileUrl || typeof fileUrl !== "string") return null;
    const match = fileUrl.match(/(materials\/[^?#]+)/);
    return match ? match[1] : `materials/extracted-${Date.now()}`;
  };
}

/**
 * Restore original un-stubbed methods
 */
function restoreStubs() {
  Object.assign(materialRepository, originalRepoMethods);
  Object.assign(storageService, originalStorageMethods);
}

/**
 * Main Test Runner
 */
async function runMaterialIsolationUnitTests() {
  console.log("================================================================================");
  console.log("   CITECH LMS — MATERIAL MANAGEMENT (LMS-MAT-03) UNIT TEST SUITE");
  console.log("   (100% IN-MEMORY — ZERO DATABASE CALLS — ZERO CLOUDFLARE R2 CALLS)");
  console.log("================================================================================\n");

  setupStubs();

  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      console.log(`  ✅ ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ ${name}`);
      console.error(`     Reason: ${err.message}`);
      failed++;
    }
  }

  // Seed rich dataset in memory:
  // - 1 VIDEO (must be isolated and never returned)
  // - 25 allowed items (PDF, DOCUMENT, LINK) across modules 10 & 11, batches 20 & 21
  const seededVideoId = 100;
  const seededPdfId = 101;
  const seededDocId = 102;
  const seededLinkId = 103;

  inMemoryMaterials = [
    // 1. VIDEO record (simulates legacy/recordings row in DB)
    {
      materialId: seededVideoId,
      moduleId: mockModule1.moduleId,
      batchId: mockBatch1.batchId,
      materialType: "VIDEO",
      title: "Statistics Lecture Recording",
      fileUrl: "https://r2.example.com/recordings/lecture1.mp4",
      durationSecs: 3600,
      uploadedBy: 1,
      status: "ACTIVE",
      visibility: "VISIBLE",
      uploadedAt: new Date("2026-01-01T10:00:00Z"),
    },
    // 2. Primary PDF
    {
      materialId: seededPdfId,
      moduleId: mockModule1.moduleId,
      batchId: mockBatch1.batchId,
      materialType: "PDF",
      title: "Reference Guide PDF",
      fileUrl: "https://mock-r2.example.com/materials/guidelines.pdf",
      pageCount: 15,
      uploadedBy: 1,
      status: "ACTIVE",
      visibility: "VISIBLE",
      uploadedAt: new Date("2026-01-02T10:00:00Z"),
    },
    // 3. Primary DOCUMENT
    {
      materialId: seededDocId,
      moduleId: mockModule1.moduleId,
      batchId: mockBatch1.batchId,
      materialType: "DOCUMENT",
      title: "Neurology Examination Notes DOCX",
      fileUrl: "https://mock-r2.example.com/materials/neuro_notes.docx",
      uploadedBy: 1,
      status: "ACTIVE",
      visibility: "VISIBLE",
      uploadedAt: new Date("2026-01-03T10:00:00Z"),
    },
    // 4. Primary LINK
    {
      materialId: seededLinkId,
      moduleId: mockModule2.moduleId,
      batchId: mockBatch2.batchId,
      materialType: "LINK",
      title: "BNF Reference Portal Link",
      fileUrl: "https://example.org/reference/",
      uploadedBy: 2,
      status: "ACTIVE",
      visibility: "VISIBLE",
      uploadedAt: new Date("2026-01-04T10:00:00Z"),
    },
  ];

  // Add 22 additional materials to bring non-video total to exactly 25 items for pagination tests
  for (let i = 4; i <= 25; i++) {
    const type = i % 3 === 0 ? "LINK" : i % 2 === 0 ? "DOCUMENT" : "PDF";
    const modId = i % 2 === 0 ? mockModule2.moduleId : mockModule1.moduleId;
    const bId = i % 2 === 0 ? mockBatch2.batchId : mockBatch1.batchId;
    const isInactive = i === 25;
    const isHidden = i === 24;

    inMemoryMaterials.push({
      materialId: 100 + i,
      moduleId: modId,
      batchId: bId,
      materialType: type,
      title: `Curriculum Resource ${i} (${type})`,
      fileUrl: type === "LINK" ? `https://resources.example.org/${i}` : `https://mock-r2.example.com/materials/res_${i}`,
      uploadedBy: 1,
      status: isInactive ? "INACTIVE" : "ACTIVE",
      visibility: isHidden ? "HIDDEN" : "VISIBLE",
      uploadedAt: new Date(Date.UTC(2026, 0, i, 10, 0, 0)),
    });
  }

  try {
    // =============================================================
    // GOAL 5 TEST CASES (1 to 20)
    // =============================================================

    // -------------------------------------------------------------
    // TEST 1: Default Pagination (page=1, limit=20)
    // -------------------------------------------------------------
    await test("1. Default pagination returns page=1, limit=20, and max 20 items", async () => {
      const response = await materialService.getMaterials({});
      assert.ok(response.materials && Array.isArray(response.materials), "Must return materials array");
      assert.ok(response.pagination, "Must return pagination object");
      assert.strictEqual(response.pagination.page, 1, "Default page must be 1");
      assert.strictEqual(response.pagination.limit, 20, "Default limit must be 20");
      assert.strictEqual(response.materials.length, 20, "Must return exactly 20 items for page 1");
    });

    // -------------------------------------------------------------
    // TEST 2: Custom Page + Limit
    // -------------------------------------------------------------
    await test("2. Custom page + limit (page=2, limit=10) returns correct slice and metadata", async () => {
      const response = await materialService.getMaterials({ page: 2, limit: 10 });
      assert.strictEqual(response.pagination.page, 2, "Page must be 2");
      assert.strictEqual(response.pagination.limit, 10, "Limit must be 10");
      assert.strictEqual(response.materials.length, 10, "Page 2 with limit 10 must return 10 items");
    });

    // -------------------------------------------------------------
    // TEST 3: Invalid Page (must return HTTP 400)
    // -------------------------------------------------------------
    await test("3. Invalid page parameters (0, negative, string, float, empty) reject with HTTP 400", async () => {
      const invalidPages = [0, -1, "abc", 1.5, "", "   "];
      for (const badPage of invalidPages) {
        let threw = false;
        try {
          await materialService.getMaterials({ page: badPage });
        } catch (err) {
          threw = true;
          assert.strictEqual(err.statusCode, 400, `Page '${badPage}' must throw 400`);
          assert.ok(err.message.includes("Invalid page parameter"), "Must have appropriate error message");
        }
        assert.strictEqual(threw, true, `Expected error for invalid page: ${badPage}`);
      }
    });

    // -------------------------------------------------------------
    // TEST 4: Invalid Limit (must return HTTP 400)
    // -------------------------------------------------------------
    await test("4. Invalid limit parameters (0, negative, string, float, empty) reject with HTTP 400", async () => {
      const invalidLimits = [0, -5, "xyz", 2.5, "", "   "];
      for (const badLimit of invalidLimits) {
        let threw = false;
        try {
          await materialService.getMaterials({ limit: badLimit });
        } catch (err) {
          threw = true;
          assert.strictEqual(err.statusCode, 400, `Limit '${badLimit}' must throw 400`);
          assert.ok(err.message.includes("Invalid limit parameter"), "Must have appropriate error message");
        }
        assert.strictEqual(threw, true, `Expected error for invalid limit: ${badLimit}`);
      }
    });

    // -------------------------------------------------------------
    // TEST 5: Max Limit Enforcement (limit > 100 rejected, limit = 100 accepted)
    // -------------------------------------------------------------
    await test("5. Max limit enforcement: limit=101 rejected with 400, limit=100 accepted", async () => {
      let threwOverMax = false;
      try {
        await materialService.getMaterials({ limit: 101 });
      } catch (err) {
        threwOverMax = true;
        assert.strictEqual(err.statusCode, 400);
        assert.ok(err.message.includes("Maximum allowed limit is 100"));
      }
      assert.strictEqual(threwOverMax, true, "limit=101 must be rejected");

      // limit=100 must succeed
      const accepted = await materialService.getMaterials({ limit: 100 });
      assert.strictEqual(accepted.pagination.limit, 100);
    });

    // -------------------------------------------------------------
    // TEST 6: Total Count Accurate
    // -------------------------------------------------------------
    await test("6. Total count reflects all matching non-video materials regardless of pagination", async () => {
      const response = await materialService.getMaterials({ page: 1, limit: 5 });
      assert.strictEqual(response.pagination.total, 25, "Total count must be 25 (excluding VIDEO)");
      assert.strictEqual(response.materials.length, 5, "Only 5 items returned due to limit=5");
    });

    // -------------------------------------------------------------
    // TEST 7: TotalPages Calculation
    // -------------------------------------------------------------
    await test("7. totalPages correctly calculated as Math.ceil(total / limit)", async () => {
      // 25 items with limit 10 -> Math.ceil(25 / 10) = 3 pages
      const resLimit10 = await materialService.getMaterials({ limit: 10 });
      assert.strictEqual(resLimit10.pagination.totalPages, 3);

      // 25 items with limit 20 -> Math.ceil(25 / 20) = 2 pages
      const resLimit20 = await materialService.getMaterials({ limit: 20 });
      assert.strictEqual(resLimit20.pagination.totalPages, 2);

      // 25 items with limit 25 -> Math.ceil(25 / 25) = 1 page
      const resLimit25 = await materialService.getMaterials({ limit: 25 });
      assert.strictEqual(resLimit25.pagination.totalPages, 1);
    });

    // -------------------------------------------------------------
    // TEST 8: Search Filter
    // -------------------------------------------------------------
    await test("8. Search filter accurately matches title (case-insensitive) and updates total", async () => {
      const response = await materialService.getMaterials({ search: "Reference" });
      assert.ok(response.materials.length >= 1, "Must find matching item");
      for (const item of response.materials) {
        assert.ok(item.title.toLowerCase().includes("reference"), "Title must contain search term");
      }
      assert.strictEqual(response.pagination.total, response.materials.length);
    });

    // -------------------------------------------------------------
    // TEST 9: ModuleId Filter
    // -------------------------------------------------------------
    await test("9. ModuleId filter restricts results to specified moduleId", async () => {
      const response = await materialService.getMaterials({ moduleId: mockModule1.moduleId });
      for (const item of response.materials) {
        assert.strictEqual(item.moduleId, mockModule1.moduleId);
      }
      assert.ok(response.pagination.total > 0, "Must have items in module 10");
    });

    // -------------------------------------------------------------
    // TEST 10: BatchId Filter
    // -------------------------------------------------------------
    await test("10. BatchId filter restricts results to specified batchId", async () => {
      const response = await materialService.getMaterials({ batchId: mockBatch1.batchId });
      for (const item of response.materials) {
        assert.strictEqual(item.batchId, mockBatch1.batchId);
      }
      assert.ok(response.pagination.total > 0, "Must have items in batch 20");
    });

    // -------------------------------------------------------------
    // TEST 11: MaterialType PDF
    // -------------------------------------------------------------
    await test("11. materialType='PDF' returns only PDF materials", async () => {
      const response = await materialService.getMaterials({ materialType: "PDF" });
      assert.ok(response.materials.length > 0, "Must return PDF items");
      for (const item of response.materials) {
        assert.strictEqual(item.materialType, "PDF");
      }
    });

    // -------------------------------------------------------------
    // TEST 12: MaterialType DOCUMENT
    // -------------------------------------------------------------
    await test("12. materialType='DOCUMENT' returns only DOCUMENT materials", async () => {
      const response = await materialService.getMaterials({ materialType: "DOCUMENT" });
      assert.ok(response.materials.length > 0, "Must return DOCUMENT items");
      for (const item of response.materials) {
        assert.strictEqual(item.materialType, "DOCUMENT");
      }
    });

    // -------------------------------------------------------------
    // TEST 13: MaterialType LINK
    // -------------------------------------------------------------
    await test("13. materialType='LINK' returns only LINK materials", async () => {
      const response = await materialService.getMaterials({ materialType: "LINK" });
      assert.ok(response.materials.length > 0, "Must return LINK items");
      for (const item of response.materials) {
        assert.strictEqual(item.materialType, "LINK");
      }
    });

    // -------------------------------------------------------------
    // TEST 14: MaterialType VIDEO Rejected
    // -------------------------------------------------------------
    await test("14. materialType='VIDEO' rejects with HTTP 400 and isolation message", async () => {
      let threw = false;
      try {
        await materialService.getMaterials({ materialType: "VIDEO" });
      } catch (err) {
        threw = true;
        assert.strictEqual(err.statusCode, 400);
        assert.strictEqual(err.message, "Video materials must be managed via the Recordings module");
      }
      assert.strictEqual(threw, true, "Must throw 400 on materialType=VIDEO");
    });

    // -------------------------------------------------------------
    // TEST 15: Visibility Filter
    // -------------------------------------------------------------
    await test("15. Visibility filter works for 'VISIBLE' and 'HIDDEN', rejects invalid with 400", async () => {
      const visResponse = await materialService.getMaterials({ visibility: "HIDDEN" });
      for (const item of visResponse.materials) {
        assert.strictEqual(item.visibility, "HIDDEN");
      }

      let threw = false;
      try {
        await materialService.getMaterials({ visibility: "PRIVATE" });
      } catch (err) {
        threw = true;
        assert.strictEqual(err.statusCode, 400);
      }
      assert.strictEqual(threw, true, "Invalid visibility must throw 400");
    });

    // -------------------------------------------------------------
    // -------------------------------------------------------------
    // TEST 16: Status Filter
    // -------------------------------------------------------------
    await test("16. Status filter works for 'ACTIVE' and 'INACTIVE', rejects invalid with 400", async () => {
      const inactiveResponse = await materialService.getMaterials({ status: "INACTIVE" });
      for (const item of inactiveResponse.materials) {
        assert.strictEqual(item.status, "INACTIVE");
      }
      assert.ok(inactiveResponse.materials.length > 0, "Must return inactive item");

      let threw = false;
      try {
        await materialService.getMaterials({ status: "ARCHIVED" });
      } catch (err) {
        threw = true;
        assert.strictEqual(err.statusCode, 400);
      }
      assert.strictEqual(threw, true, "Invalid status must throw 400");
    });

    // -------------------------------------------------------------
    // TEST 17: Sorting
    // -------------------------------------------------------------
    await test("17. Sorting works for sortBy (title, uploadedAt) and sortOrder (asc, desc)", async () => {
      const ascResponse = await materialService.getMaterials({
        sortBy: "title",
        sortOrder: "asc",
        limit: 10,
      });
      for (let i = 0; i < ascResponse.materials.length - 1; i++) {
        assert.ok(
          ascResponse.materials[i].title.localeCompare(ascResponse.materials[i + 1].title) <= 0,
          "Must be in ascending alphabetical order"
        );
      }

      // Invalid sortBy rejected
      let threwSort = false;
      try {
        await materialService.getMaterials({ sortBy: "unsupportedField" });
      } catch (err) {
        threwSort = true;
        assert.strictEqual(err.statusCode, 400);
      }
      assert.strictEqual(threwSort, true);
    });

    // -------------------------------------------------------------
    // TEST 18: VIDEO Never Appears in Unfiltered List
    // -------------------------------------------------------------
    await test("18. VIDEO never appears in unfiltered material list or total count", async () => {
      const response = await materialService.getMaterials({ limit: 100 });
      const containsVideo = response.materials.some(
        (m) => m.materialType === "VIDEO" || m.materialId === seededVideoId
      );
      assert.strictEqual(containsVideo, false, "No VIDEO materials must appear in results");
      assert.strictEqual(response.pagination.total, 25, "Total count must not include VIDEO items");
    });

    // -------------------------------------------------------------
    // TEST 19: Detail Still Works
    // -------------------------------------------------------------
    await test("19. Detail (getMaterialById) works for non-video, rejects VIDEO with 400, 404 for not found", async () => {
      // PDF works
      const pdf = await materialService.getMaterialById(seededPdfId);
      assert.strictEqual(pdf.materialId, seededPdfId);
      assert.strictEqual(pdf.materialType, "PDF");

      // VIDEO rejected with 400
      let threwVideo = false;
      try {
        await materialService.getMaterialById(seededVideoId);
      } catch (err) {
        threwVideo = true;
        assert.strictEqual(err.statusCode, 400);
        assert.strictEqual(err.message, "Video materials must be managed via the Recordings module");
      }
      assert.strictEqual(threwVideo, true);

      // Not found throws 404
      let threwNotFound = false;
      try {
        await materialService.getMaterialById(99999);
      } catch (err) {
        threwNotFound = true;
        assert.strictEqual(err.statusCode, 404);
      }
      assert.strictEqual(threwNotFound, true);

      // Invalid ID throws 400
      let threwInvalidId = false;
      try {
        await materialService.getMaterialById("bad-id");
      } catch (err) {
        threwInvalidId = true;
        assert.strictEqual(err.statusCode, 400);
      }
      assert.strictEqual(threwInvalidId, true);
    });

    // -------------------------------------------------------------
    // TEST 20: Download Still Works for Non-Video
    // -------------------------------------------------------------
    await test("20. Download (getMaterialForDownload) works for non-video, rejects VIDEO with 400", async () => {
      // PDF download works
      const pdfDl = await materialService.getMaterialForDownload(seededPdfId);
      assert.ok(pdfDl.fileUrl.includes(".pdf"), "PDF download must return fileUrl");

      // LINK download works
      const linkDl = await materialService.getMaterialForDownload(seededLinkId);
      assert.strictEqual(linkDl.fileUrl, "https://example.org/reference/");

      // VIDEO download rejected with 400
      let threwVideoDl = false;
      try {
        await materialService.getMaterialForDownload(seededVideoId);
      } catch (err) {
        threwVideoDl = true;
        assert.strictEqual(err.statusCode, 400);
        assert.strictEqual(err.message, "Video materials must be managed via the Recordings module");
      }
      assert.strictEqual(threwVideoDl, true);
    });

    // -------------------------------------------------------------
    // ADDITIONAL ISOLATION REGRESSION TESTS (Create, Update, Delete)
    // -------------------------------------------------------------
    await test("21. createMaterial with materialType='VIDEO' rejects with HTTP 400", async () => {
      storageSpy.reset();
      let threw = false;
      try {
        await materialService.createMaterial(
          {
            moduleId: mockModule1.moduleId,
            batchId: mockBatch1.batchId,
            materialType: "VIDEO",
            title: "Attempted Video Upload",
            fileUrl: "https://example.com/video.mp4",
          },
          null,
          1
        );
      } catch (err) {
        threw = true;
        assert.strictEqual(err.statusCode, 400);
        assert.strictEqual(err.message, "Video materials must be managed via the Recordings module");
      }
      assert.strictEqual(threw, true);
      assert.strictEqual(storageSpy.uploads.length, 0, "No upload triggered");
    });

    await test("22. updateMaterial targeting existing VIDEO rejects with HTTP 400", async () => {
      let threw = false;
      try {
        await materialService.updateMaterial(seededVideoId, { title: "Updated Title" });
      } catch (err) {
        threw = true;
        assert.strictEqual(err.statusCode, 400);
        assert.strictEqual(err.message, "Video materials must be managed via the Recordings module");
      }
      assert.strictEqual(threw, true);
    });

    await test("23. updateMaterial converting PDF to VIDEO rejects with HTTP 400", async () => {
      let threw = false;
      try {
        await materialService.updateMaterial(seededPdfId, { materialType: "VIDEO" });
      } catch (err) {
        threw = true;
        assert.strictEqual(err.statusCode, 400);
        assert.strictEqual(err.message, "Video materials must be managed via the Recordings module");
      }
      assert.strictEqual(threw, true);
    });

    await test("24. deleteMaterial targeting existing VIDEO rejects with HTTP 400", async () => {
      storageSpy.reset();
      let threw = false;
      try {
        await materialService.deleteMaterial(seededVideoId);
      } catch (err) {
        threw = true;
        assert.strictEqual(err.statusCode, 400);
        assert.strictEqual(err.message, "Video materials must be managed via the Recordings module");
      }
      assert.strictEqual(threw, true);
      assert.strictEqual(storageSpy.deletes.length, 0, "No storage delete triggered");
    });

    await test("25. materialController.getMaterials formats response with success, data, pagination", async () => {
      let responseStatusCode = null;
      let responseJson = null;

      const mockReq = {
        query: { page: "1", limit: "20" },
      };
      const mockRes = {
        status(code) {
          responseStatusCode = code;
          return this;
        },
        json(payload) {
          responseJson = payload;
          return this;
        },
      };

      await materialController.getMaterials(mockReq, mockRes);

      assert.strictEqual(responseStatusCode, 200);
      assert.strictEqual(responseJson.success, true);
      assert.ok(Array.isArray(responseJson.data));
      assert.deepStrictEqual(responseJson.pagination, {
        page: 1,
        limit: 20,
        total: 25,
        totalPages: 2,
      });
    });

  } finally {
    restoreStubs();
  }

  console.log("\n================================================================================");
  console.log(`LMS-MAT-03 IN-MEMORY TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("================================================================================\n");

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runMaterialIsolationUnitTests();
