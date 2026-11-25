/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Student teams (Online/Physical x Individual/Group), material audiences,
 * course-wide material uploads and shared-file safety.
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

// 2. Import modules under test
const { normalizeAudienceTeams, normalizeTeam, STUDENT_TEAMS } = require("../src/config/studentTeams");
const studentMaterialRepository = require("../src/repositories/studentMaterial.repository");
const materialRepository = require("../src/repositories/material.repository");
const storageService = require("../src/services/storage.service");
const materialService = require("../src/services/material.service");
const studentService = require("../src/services/student.service");
const { validateUpdateEnrollment, validateBatchAssignment } = require("../src/validators/student.validator");

const originals = {
  material: { ...materialRepository },
  storage: { ...storageService },
};

function restoreStubs() {
  Object.assign(materialRepository, originals.material);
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

async function expectStatus(promiseOrFn, statusCode, messagePart) {
  let caught = null;
  try {
    await (typeof promiseOrFn === "function" ? promiseOrFn() : promiseOrFn);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `expected an error with status ${statusCode}`);
  assert.strictEqual(caught.statusCode, statusCode, `status: ${caught.message}`);
  if (messagePart) assert.ok(caught.message.includes(messagePart), `message: ${caught.message}`);
}

/**
 * Evaluate the team part of studentVisibleWhere against one material, the way
 * Postgres would: every AND clause must hold, and each is an OR of batch scopes.
 */
function passesTeamRule(where, material) {
  const audience = material.audienceTeams || [];
  if (!where.batchId.in.includes(material.batchId)) return false;
  return where.AND.every((clause) =>
    clause.OR.some((scope) => {
      if (scope.batchId !== material.batchId) return false;
      if (scope.audienceTeams?.isEmpty) return audience.length === 0;
      return scope.OR.some((alt) =>
        alt.audienceTeams.isEmpty ? audience.length === 0 : audience.includes(alt.audienceTeams.has)
      );
    })
  );
}

/** A mock Express response for validator middleware */
function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function runValidator(validator, body) {
  const req = { body };
  const res = mockRes();
  let nextCalled = false;
  validator(req, res, () => {
    nextCalled = true;
  });
  return { req, res, nextCalled };
}

// Fixture for material creation: course 1 has batches 10 and 11, course 2 has batch 20
const BATCHES = {
  10: { batchId: 10, courseId: 1 },
  11: { batchId: 11, courseId: 1 },
  20: { batchId: 20, courseId: 2 },
};

function stubCreateRepo() {
  const calls = { single: null, many: null };
  materialRepository.getModuleById = async (id) => (id === 5 ? { moduleId: 5, courseId: 1 } : null);
  materialRepository.getBatchById = async (id) => BATCHES[id] || null;
  materialRepository.getCourseById = async () => ({ courseId: 1, durationWeeks: 12 });
  materialRepository.createMaterial = async (data) => {
    calls.single = data;
    return { materialId: 1, ...data };
  };
  materialRepository.createMaterialsForBatches = async (data, batchIds) => {
    calls.many = { data, batchIds };
    return batchIds.map((batchId, i) => ({ materialId: 100 + i, ...data, batchId }));
  };
  return calls;
}

const LINK_MATERIAL = {
  moduleId: 5,
  category: "GUIDELINE",
  materialType: "LINK",
  title: "Reference guide",
  fileUrl: "https://example.org/guide",
};

async function run() {
  console.log("\nStudent teams & material audiences\n");

  // -------------------------------------------------------------------------
  // Team values
  // -------------------------------------------------------------------------
  await test("1. Audiences accept arrays, JSON and comma lists, deduplicated in a fixed order", async () => {
    assert.deepStrictEqual(normalizeAudienceTeams(["physical_group", "ONLINE_GROUP", "ONLINE_GROUP"]), [
      "ONLINE_GROUP",
      "PHYSICAL_GROUP",
    ]);
    assert.deepStrictEqual(normalizeAudienceTeams('["ONLINE_INDIVIDUAL"]'), ["ONLINE_INDIVIDUAL"]);
    assert.deepStrictEqual(normalizeAudienceTeams("ONLINE_GROUP, PHYSICAL_GROUP"), ["ONLINE_GROUP", "PHYSICAL_GROUP"]);
  });

  await test("2. An empty audience, or every team, is stored as [] meaning everyone", async () => {
    assert.deepStrictEqual(normalizeAudienceTeams(undefined), []);
    assert.deepStrictEqual(normalizeAudienceTeams(""), []);
    assert.deepStrictEqual(normalizeAudienceTeams("[]"), []);
    assert.deepStrictEqual(normalizeAudienceTeams([...STUDENT_TEAMS]), []);
  });

  await test("3. Unknown teams are rejected", async () => {
    await expectStatus(() => normalizeAudienceTeams(["HYBRID_GROUP"]), 400, "Invalid team");
    await expectStatus(() => normalizeTeam("everyone"), 400, "Invalid team");
    await expectStatus(() => normalizeAudienceTeams("{bad json"), 400);
  });

  // -------------------------------------------------------------------------
  // What a student sees
  // -------------------------------------------------------------------------
  const MATERIALS = [
    { id: "everyone-10", batchId: 10, audienceTeams: [] },
    { id: "online-group-10", batchId: 10, audienceTeams: ["ONLINE_GROUP"] },
    { id: "all-online-10", batchId: 10, audienceTeams: ["ONLINE_INDIVIDUAL", "ONLINE_GROUP"] },
    { id: "physical-10", batchId: 10, audienceTeams: ["PHYSICAL_INDIVIDUAL", "PHYSICAL_GROUP"] },
    { id: "online-individual-10", batchId: 10, audienceTeams: ["ONLINE_INDIVIDUAL"] },
    { id: "physical-group-11", batchId: 11, audienceTeams: ["PHYSICAL_GROUP"] },
    { id: "online-group-11", batchId: 11, audienceTeams: ["ONLINE_GROUP"] },
    { id: "everyone-20", batchId: 20, audienceTeams: [] },
  ];

  await test("4. A student sees everyone-materials and those aimed at their team, per batch", async () => {
    // Online-group in batch 10, physical-group in batch 11, not enrolled in 20
    const where = studentMaterialRepository.studentVisibleWhere(
      [
        { batchId: 10, team: "ONLINE_GROUP" },
        { batchId: 11, team: "PHYSICAL_GROUP" },
      ],
      new Date()
    );
    const seen = MATERIALS.filter((m) => passesTeamRule(where, m)).map((m) => m.id);
    assert.deepStrictEqual(seen, ["everyone-10", "online-group-10", "all-online-10", "physical-group-11"]);
  });

  await test("5. A team in one batch never unlocks team-materials in another batch", async () => {
    const where = studentMaterialRepository.studentVisibleWhere([{ batchId: 11, team: "ONLINE_GROUP" }], new Date());
    const seen = MATERIALS.filter((m) => passesTeamRule(where, m)).map((m) => m.id);
    assert.deepStrictEqual(seen, ["online-group-11"]);
  });

  await test("6. Without a known team, only everyone-materials are visible (fails closed)", async () => {
    const where = studentMaterialRepository.studentVisibleWhere([10], new Date());
    const seen = MATERIALS.filter((m) => passesTeamRule(where, m)).map((m) => m.id);
    assert.deepStrictEqual(seen, ["everyone-10"]);
  });

  await test("7. Filters that replace batchId or OR cannot remove the team rule", async () => {
    const where = studentMaterialRepository.studentVisibleWhere([{ batchId: 10, team: "ONLINE_GROUP" }], new Date());
    where.batchId = 10; // what the batch filter in listMaterials does
    assert.ok(Array.isArray(where.AND) && where.AND.length === 1, "team rule lives under AND");
    assert.ok(Array.isArray(where.OR), "deadline rule still present");
  });

  // -------------------------------------------------------------------------
  // Uploading
  // -------------------------------------------------------------------------
  await test("8. A single-batch upload works as before and stores its audience", async () => {
    const calls = stubCreateRepo();
    const created = await materialService.createMaterial(
      { ...LINK_MATERIAL, batchId: 10, audienceTeams: '["PHYSICAL_GROUP","PHYSICAL_INDIVIDUAL"]' },
      null,
      1
    );
    assert.strictEqual(calls.single.batchId, 10);
    assert.deepStrictEqual(calls.single.audienceTeams, ["PHYSICAL_INDIVIDUAL", "PHYSICAL_GROUP"]);
    assert.strictEqual(calls.many, null);
    assert.ok(!("batchCopies" in created));
  });

  await test("9. An upload without an audience is visible to everyone", async () => {
    const calls = stubCreateRepo();
    await materialService.createMaterial({ ...LINK_MATERIAL, batchId: 10 }, null, 1);
    assert.deepStrictEqual(calls.single.audienceTeams, []);
  });

  await test("10. A course-wide upload creates one copy per selected batch, atomically", async () => {
    const calls = stubCreateRepo();
    const created = await materialService.createMaterial(
      { ...LINK_MATERIAL, batchIds: "[10,11,10]", audienceTeams: ["ONLINE_GROUP"], weekNumber: 3 },
      null,
      1
    );
    assert.deepStrictEqual(calls.many.batchIds, [10, 11], "duplicates removed");
    assert.ok(!("batchId" in calls.many.data), "batch comes from each copy");
    assert.deepStrictEqual(calls.many.data.audienceTeams, ["ONLINE_GROUP"]);
    assert.strictEqual(calls.many.data.weekNumber, 3);
    assert.strictEqual(created.batchCopies.length, 2);
    assert.strictEqual(created.materialId, 100, "first copy returned as the material");
  });

  await test("11. Every batch of a course-wide upload must belong to the module's course", async () => {
    stubCreateRepo();
    await expectStatus(
      materialService.createMaterial({ ...LINK_MATERIAL, batchIds: [10, 20] }, null, 1),
      400,
      "module's course"
    );
  });

  await test("12. A missing batch or an empty batch list is rejected", async () => {
    stubCreateRepo();
    await expectStatus(materialService.createMaterial({ ...LINK_MATERIAL, batchIds: [10, 99] }, null, 1), 404);
    await expectStatus(materialService.createMaterial({ ...LINK_MATERIAL, batchIds: "[]" }, null, 1), 400, "at least one batch");
  });

  await test("13. A file is uploaded once for a course-wide upload, and removed if saving fails", async () => {
    const uploads = [];
    const deleted = [];
    stubCreateRepo();
    materialRepository.createMaterialsForBatches = async () => {
      throw new Error("db down");
    };
    storageService.uploadFile = async (args) => {
      uploads.push(args);
      return { key: "materials/a.pdf", fileUrl: "https://r2/materials/a.pdf" };
    };
    storageService.deleteFile = async (key) => deleted.push(key);

    const file = { buffer: Buffer.from("%PDF-1.7"), mimetype: "application/pdf", originalname: "a.pdf", size: 8 };
    let threw = false;
    try {
      await materialService.createMaterial(
        { ...LINK_MATERIAL, materialType: "PDF", category: "LECTURE_MATERIAL", fileUrl: undefined, batchIds: [10, 11] },
        file,
        1
      );
    } catch {
      threw = true;
    }
    assert.ok(threw);
    assert.strictEqual(uploads.length, 1, "one stored object shared by the copies");
    assert.deepStrictEqual(deleted, ["materials/a.pdf"]);
  });

  await test("14. Bulk upload returns every batch copy", async () => {
    stubCreateRepo();
    const list = await materialService.createMaterialsBulk(
      [
        { ...LINK_MATERIAL, batchIds: [10, 11] },
        { ...LINK_MATERIAL, batchId: 10 },
      ],
      [],
      1
    );
    assert.strictEqual(list.length, 3);
  });

  // -------------------------------------------------------------------------
  // Editing and deleting with shared files
  // -------------------------------------------------------------------------
  await test("15. The audience can be edited, and cleared back to everyone", async () => {
    let updated = null;
    materialRepository.getMaterialById = async () => ({ materialId: 7, materialType: "LINK", category: "GUIDELINE", batchId: 10, moduleId: 5 });
    materialRepository.updateMaterial = async (id, data) => {
      updated = data;
      return { materialId: id, ...data };
    };
    await materialService.updateMaterial(7, { audienceTeams: ["ONLINE_INDIVIDUAL"] });
    assert.deepStrictEqual(updated.audienceTeams, ["ONLINE_INDIVIDUAL"]);
    await materialService.updateMaterial(7, { audienceTeams: "[]" });
    assert.deepStrictEqual(updated.audienceTeams, []);
  });

  function stubDelete(othersUsingFile) {
    const deleted = [];
    materialRepository.getMaterialWithDependencyCounts = async () => ({
      materialId: 7,
      materialType: "PDF",
      fileUrl: "https://r2/materials/a.pdf",
      _count: { materialProgress: 0 },
    });
    materialRepository.deleteMaterial = async (id) => ({ materialId: id });
    materialRepository.countOtherMaterialsUsingFile = async () => othersUsingFile;
    storageService.extractKeyFromUrl = () => "materials/a.pdf";
    storageService.deleteFile = async (key) => deleted.push(key);
    return deleted;
  }

  await test("16. Deleting one batch's copy keeps the file the other copies still use", async () => {
    const deleted = stubDelete(1);
    await materialService.deleteMaterial(7);
    assert.deepStrictEqual(deleted, []);
  });

  await test("17. Deleting the last copy removes the file", async () => {
    const deleted = stubDelete(0);
    await materialService.deleteMaterial(7);
    assert.deepStrictEqual(deleted, ["materials/a.pdf"]);
  });

  await test("18. Replacing a shared file on one copy leaves the old file for the others", async () => {
    const deleted = [];
    materialRepository.getMaterialById = async () => ({
      materialId: 7,
      materialType: "PDF",
      category: "LECTURE_MATERIAL",
      fileUrl: "https://r2/materials/a.pdf",
      batchId: 10,
      moduleId: 5,
    });
    materialRepository.updateMaterial = async (id, data) => ({ materialId: id, ...data });
    materialRepository.countOtherMaterialsUsingFile = async () => 1;
    storageService.uploadFile = async () => ({ key: "materials/b.pdf", fileUrl: "https://r2/materials/b.pdf" });
    storageService.extractKeyFromUrl = () => "materials/a.pdf";
    storageService.deleteFile = async (key) => deleted.push(key);

    const file = { buffer: Buffer.from("%PDF-1.7"), mimetype: "application/pdf", originalname: "b.pdf", size: 8 };
    await materialService.updateMaterial(7, {}, file);
    assert.deepStrictEqual(deleted, []);
  });

  // -------------------------------------------------------------------------
  // Assigning students to teams
  // -------------------------------------------------------------------------
  await test("19. Assigning a student accepts a team, normalized, and rejects unknown ones", async () => {
    const ok = runValidator(validateBatchAssignment, { batchId: 10, team: "physical_individual" });
    assert.ok(ok.nextCalled);
    assert.strictEqual(ok.req.body.team, "PHYSICAL_INDIVIDUAL");

    const bad = runValidator(validateBatchAssignment, { batchId: 10, team: "VIP" });
    assert.ok(!bad.nextCalled);
    assert.strictEqual(bad.res.statusCode, 400);
    assert.ok(bad.res.body.errors.team);
  });

  await test("20. A student's team can be changed on its own", async () => {
    const ok = runValidator(validateUpdateEnrollment, { team: "ONLINE_INDIVIDUAL" });
    assert.ok(ok.nextCalled, "team alone is a valid update");
    const empty = runValidator(validateUpdateEnrollment, {});
    assert.strictEqual(empty.res.statusCode, 400);
  });

  await test("21. Registering a student with an unknown team is rejected before anything is saved", async () => {
    await expectStatus(
      studentService.registerStudent({ fullName: "Test Student", email: "t@example.com", team: "VIP" }),
      400,
      "Invalid team"
    );
  });

  restoreStubs();

  console.log("\n" + "=".repeat(80));
  console.log(`MATERIAL TEAMS TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");

  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  restoreStubs();
  console.error("Test runner crashed:", error);
  process.exit(1);
});
