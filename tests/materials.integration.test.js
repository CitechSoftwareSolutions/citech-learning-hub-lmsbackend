/**
 * Material Management (LMS-MAT-02..05) end to end, against the REAL database and
 * REAL Cloudflare R2 bucket configured in .env.
 *
 * Covers the category/type split, all five delivery formats (PDF, DOCUMENT,
 * IMAGE, LINK, TEXT), student download control, and Recordings isolation.
 *
 * It seeds its own course/module/batch/admin (unique per run), and tears down
 * every row and every R2 object it created — including on failure.
 *
 * Run:  npm run test:materials:db
 */
const assert = require("assert");
const http = require("http");
const bcrypt = require("bcryptjs");

// Keep the suite offline apart from the database and R2: the mailer would
// otherwise stall for a minute trying to open an Ethereal sandbox inbox.
require("nodemailer").createTestAccount = async () => {
  throw new Error("offline in tests");
};

const app = require("../src/app");
const prisma = require("../src/config/db");
const storageService = require("../src/services/storage.service");
const pdfService = require("../src/services/pdf.service");
const { createToken } = require("../src/middleware/auth.middleware");

let server;
let baseUrl;

function startServer() {
  return new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, () => {
      baseUrl = `http://localhost:${server.address().port}`;
      resolve();
    });
  });
}

function stopServer() {
  return new Promise((resolve) => (server ? server.close(resolve) : resolve()));
}

/** JSON or multipart request that never follows redirects. */
async function request(method, path, { token, form, query } = {}) {
  const url = new URL(baseUrl + path);
  if (query) {
    Object.entries(query).forEach(([k, v]) => {
      if (v !== undefined) url.searchParams.set(k, String(v));
    });
  }

  const res = await fetch(url, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
    redirect: "manual",
  });

  let json = null;
  const text = await res.text();
  try {
    json = JSON.parse(text);
  } catch {
    /* redirect bodies are empty */
  }

  return { status: res.status, json, location: res.headers.get("location") };
}

function buildForm(fields, file) {
  const form = new FormData();
  Object.entries(fields).forEach(([k, v]) => {
    if (v !== undefined && v !== null) form.append(k, String(v));
  });
  if (file) {
    form.append("file", new Blob([file.buffer], { type: file.mimetype }), file.name);
  }
  return form;
}

// A 1x1 transparent PNG
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

/**
 * A pooled Neon connection can time out on the first query after an idle
 * period. Warm it up before the suite so a cold start is not reported as a
 * test failure.
 */
async function warmUpDatabase(attempts = 4) {
  for (let i = 1; i <= attempts; i++) {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return;
    } catch (err) {
      if (i === attempts) throw err;
      console.log(`  … database not ready (${err.code || err.message}), retry ${i}/${attempts - 1}`);
      await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
}

async function run() {
  await startServer();
  await warmUpDatabase();

  let passed = 0;
  let failed = 0;
  const failures = [];

  async function test(name, fn) {
    try {
      await fn();
      console.log(`  ✅ ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ ${name}`);
      console.error(`     ${err.message}`);
      failed++;
      failures.push(name);
    }
  }

  const stamp = Date.now();
  const createdMaterialIds = [];
  const r2KeysSeen = new Set();
  let adminUser;
  let studentUser;
  let course;
  let moduleRow;
  let batch;
  let otherCourse;
  let otherBatch;
  let adminToken;
  let studentToken;

  /** Track the R2 object behind a material so teardown can verify/remove it. */
  function trackR2(material) {
    if (material && material.fileUrl && material.materialType !== "LINK") {
      const key = storageService.extractKeyFromUrl(material.fileUrl);
      if (key) r2KeysSeen.add(key);
    }
  }

  async function r2Exists(key) {
    const signed = await storageService.getSignedDownloadUrl({ key });
    const res = await fetch(signed, { method: "GET" });
    return res.status === 200;
  }

  console.log("=".repeat(80));
  console.log("   CITECH LMS — MATERIAL MANAGEMENT INTEGRATION SUITE (REAL DB + REAL R2)");
  console.log("=".repeat(80) + "\n");

  try {
    console.log("--- SECTION 0: Seeding ---");
    await test("Seeds admin, student, course, module and batch", async () => {
      const passwordHash = await bcrypt.hash("MaterialPass2026!", 10);

      adminUser = await prisma.user.create({
        data: {
          fullName: "Material Admin",
          email: `material.admin.${stamp}@nhs.net`,
          passwordHash,
          role: "ADMIN",
          status: "ACTIVE",
        },
      });
      studentUser = await prisma.user.create({
        data: {
          fullName: "Material Student",
          email: `material.student.${stamp}@nhs.net`,
          passwordHash,
          role: "STUDENT",
          status: "ACTIVE",
        },
      });

      adminToken = createToken({
        userId: adminUser.userId,
        email: adminUser.email,
        role: "ADMIN",
      });
      studentToken = createToken({
        userId: studentUser.userId,
        email: studentUser.email,
        role: "STUDENT",
      });

      course = await prisma.course.create({
        data: {
          courseName: `Material Course ${stamp}`,
          price: 100,
          durationWeeks: 8,
          status: "ACTIVE",
        },
      });
      moduleRow = await prisma.module.create({
        data: {
          courseId: course.courseId,
          moduleName: "Foundations",
          moduleOrder: 1,
          status: "ACTIVE",
        },
      });
      batch = await prisma.batch.create({
        data: {
          courseId: course.courseId,
          batchName: `Batch ${stamp}`,
          capacity: 50,
          accessStatus: "OPEN",
          status: "ACTIVE",
        },
      });

      otherCourse = await prisma.course.create({
        data: {
          courseName: `Other Course ${stamp}`,
          price: 100,
          durationWeeks: 8,
          status: "ACTIVE",
        },
      });
      otherBatch = await prisma.batch.create({
        data: {
          courseId: otherCourse.courseId,
          batchName: `Other Batch ${stamp}`,
          capacity: 10,
          accessStatus: "OPEN",
          status: "ACTIVE",
        },
      });

      assert.ok(adminUser.userId && moduleRow.moduleId && batch.batchId);
    });

    const baseFields = () => ({
      moduleId: moduleRow.moduleId,
      batchId: batch.batchId,
    });

    console.log("\n--- SECTION 1: Create, one per content type ---");

    let pdfMaterial;
    await test("Creates a SUMMARY / PDF and stores the object in R2", async () => {
      const pdfBuffer = await pdfService.generateSummaryPdf({
        title: "Seed",
        content: "- seeded pdf",
      });
      const res = await request("POST", "/api/materials", {
        token: adminToken,
        form: buildForm(
          {
            ...baseFields(),
            category: "SUMMARY",
            materialType: "PDF",
            title: "Statistics Summary",
            description: "Reference PDF",
          },
          { buffer: pdfBuffer, mimetype: "application/pdf", name: "statistics.pdf" }
        ),
      });

      assert.strictEqual(res.status, 201, JSON.stringify(res.json));
      pdfMaterial = res.json.data;
      createdMaterialIds.push(pdfMaterial.materialId);
      trackR2(pdfMaterial);

      assert.strictEqual(pdfMaterial.category, "SUMMARY");
      assert.strictEqual(pdfMaterial.materialType, "PDF");
      assert.strictEqual(pdfMaterial.allowDownload, true);
      assert.strictEqual(pdfMaterial.fileName, "statistics.pdf");
      assert.strictEqual(pdfMaterial.mimeType, "application/pdf");
      assert.ok(pdfMaterial.fileSizeBytes > 0, "file size must be recorded");

      const key = storageService.extractKeyFromUrl(pdfMaterial.fileUrl);
      assert.ok(key, "stored fileUrl must resolve to an R2 key");
      assert.strictEqual(await r2Exists(key), true, "object must exist in R2");
    });

    let docMaterial;
    await test("Creates a LECTURE_MATERIAL / DOCUMENT", async () => {
      const res = await request("POST", "/api/materials", {
        token: adminToken,
        form: buildForm(
          {
            ...baseFields(),
            category: "LECTURE_MATERIAL",
            materialType: "DOCUMENT",
            title: "Communication Skills Handout",
          },
          {
            buffer: Buffer.from("PK\u0003\u0004 fake docx payload"),
            mimetype:
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            name: "handout.docx",
          }
        ),
      });

      assert.strictEqual(res.status, 201, JSON.stringify(res.json));
      docMaterial = res.json.data;
      createdMaterialIds.push(docMaterial.materialId);
      trackR2(docMaterial);
      assert.strictEqual(docMaterial.materialType, "DOCUMENT");
      assert.strictEqual(docMaterial.category, "LECTURE_MATERIAL");
    });

    let imageMaterial;
    await test("Creates a SHORT_NOTE / IMAGE", async () => {
      const res = await request("POST", "/api/materials", {
        token: adminToken,
        form: buildForm(
          {
            ...baseFields(),
            category: "SHORT_NOTE",
            materialType: "IMAGE",
            title: "Process Flow Diagram",
          },
          { buffer: PNG_BYTES, mimetype: "image/png", name: "process-flow.png" }
        ),
      });

      assert.strictEqual(res.status, 201, JSON.stringify(res.json));
      imageMaterial = res.json.data;
      createdMaterialIds.push(imageMaterial.materialId);
      trackR2(imageMaterial);
      assert.strictEqual(imageMaterial.materialType, "IMAGE");
      assert.strictEqual(imageMaterial.mimeType, "image/png");
    });

    let linkMaterial;
    await test("Creates a GUIDELINE / LINK without touching storage", async () => {
      const res = await request("POST", "/api/materials", {
        token: adminToken,
        form: buildForm({
          ...baseFields(),
          category: "GUIDELINE",
          materialType: "LINK",
          title: "BNF Reference Portal",
          fileUrl: "https://example.org/reference/",
        }),
      });

      assert.strictEqual(res.status, 201, JSON.stringify(res.json));
      linkMaterial = res.json.data;
      createdMaterialIds.push(linkMaterial.materialId);
      assert.strictEqual(linkMaterial.fileUrl, "https://example.org/reference/");
      assert.strictEqual(linkMaterial.fileName, null);
    });

    let textMaterial;
    await test("Creates a SHORT_NOTE / TEXT and renders the typed summary into a PDF", async () => {
      const summary =
        "Key points:\n- Offer ACE inhibitor to under 55s\n- Step 2: add CCB\n\nMonitoring:\n1. Recheck BP at 4 weeks\n2. Annual U&Es";

      const res = await request("POST", "/api/materials", {
        token: adminToken,
        form: buildForm({
          ...baseFields(),
          category: "SHORT_NOTE",
          materialType: "TEXT",
          title: "Statistics Step by Step",
          textContent: summary,
        }),
      });

      assert.strictEqual(res.status, 201, JSON.stringify(res.json));
      textMaterial = res.json.data;
      createdMaterialIds.push(textMaterial.materialId);
      trackR2(textMaterial);

      assert.strictEqual(textMaterial.materialType, "TEXT");
      assert.strictEqual(textMaterial.textContent, summary, "source text must be kept editable");
      assert.strictEqual(textMaterial.mimeType, "application/pdf");
      assert.ok(
        textMaterial.fileName.endsWith(".pdf"),
        `generated file must be a PDF, got ${textMaterial.fileName}`
      );

      // The stored object must be a real, fetchable PDF
      const key = storageService.extractKeyFromUrl(textMaterial.fileUrl);
      const signed = await storageService.getSignedDownloadUrl({ key });
      const fetched = Buffer.from(await (await fetch(signed)).arrayBuffer());
      assert.strictEqual(
        fetched.subarray(0, 5).toString(),
        "%PDF-",
        "generated summary must be a valid PDF"
      );
    });

    console.log("\n--- SECTION 2: Validation ---");

    await test("Rejects a create with no category", async () => {
      const res = await request("POST", "/api/materials", {
        token: adminToken,
        form: buildForm({
          ...baseFields(),
          materialType: "LINK",
          title: "No category",
          fileUrl: "https://example.com/x",
        }),
      });
      assert.strictEqual(res.status, 400);
      assert.match(res.json.message, /category is required/i);
    });

    await test("Rejects an invalid category", async () => {
      const res = await request("POST", "/api/materials", {
        token: adminToken,
        form: buildForm({
          ...baseFields(),
          category: "RECORDINGS",
          materialType: "LINK",
          title: "Bad category",
          fileUrl: "https://example.com/x",
        }),
      });
      assert.strictEqual(res.status, 400);
      assert.match(res.json.message, /Invalid material category/i);
    });

    await test("Rejects materialType=VIDEO, pointing at the Recordings module", async () => {
      const res = await request("POST", "/api/materials", {
        token: adminToken,
        form: buildForm({
          ...baseFields(),
          category: "LECTURE_MATERIAL",
          materialType: "VIDEO",
          title: "Attempted video",
          fileUrl: "https://example.com/v.mp4",
        }),
      });
      assert.strictEqual(res.status, 400);
      assert.strictEqual(
        res.json.message,
        "Video materials must be managed via the Recordings module"
      );
    });

    await test("Rejects a PNG uploaded as a PDF material", async () => {
      const res = await request("POST", "/api/materials", {
        token: adminToken,
        form: buildForm(
          {
            ...baseFields(),
            category: "SHORT_NOTE",
            materialType: "PDF",
            title: "Wrong format",
          },
          { buffer: PNG_BYTES, mimetype: "image/png", name: "not-a-pdf.png" }
        ),
      });
      assert.strictEqual(res.status, 400);
      assert.match(res.json.message, /Invalid file format for PDF/i);
    });

    await test("Rejects a PDF uploaded as an IMAGE material", async () => {
      const res = await request("POST", "/api/materials", {
        token: adminToken,
        form: buildForm(
          {
            ...baseFields(),
            category: "SHORT_NOTE",
            materialType: "IMAGE",
            title: "Wrong format",
          },
          {
            buffer: Buffer.from("%PDF-1.4 fake"),
            mimetype: "application/pdf",
            name: "x.pdf",
          }
        ),
      });
      assert.strictEqual(res.status, 400);
      assert.match(res.json.message, /Invalid file format for IMAGE/i);
    });

    await test("Rejects TEXT material with no summary body", async () => {
      const res = await request("POST", "/api/materials", {
        token: adminToken,
        form: buildForm({
          ...baseFields(),
          category: "SUMMARY",
          materialType: "TEXT",
          title: "Empty summary",
          textContent: "   ",
        }),
      });
      assert.strictEqual(res.status, 400);
      assert.match(res.json.message, /textContent.*required|required for TEXT/i);
    });

    await test("Rejects a module and batch from different courses", async () => {
      const res = await request("POST", "/api/materials", {
        token: adminToken,
        form: buildForm({
          moduleId: moduleRow.moduleId,
          batchId: otherBatch.batchId,
          category: "OTHER",
          materialType: "LINK",
          title: "Mismatched",
          fileUrl: "https://example.com/x",
        }),
      });
      assert.strictEqual(res.status, 400);
      assert.match(res.json.message, /different courses/i);
    });

    await test("Rejects a non-admin create (403)", async () => {
      const res = await request("POST", "/api/materials", {
        token: studentToken,
        form: buildForm({
          ...baseFields(),
          category: "OTHER",
          materialType: "LINK",
          title: "Student upload",
          fileUrl: "https://example.com/x",
        }),
      });
      assert.strictEqual(res.status, 403);
    });

    console.log("\n--- SECTION 3: List & filter ---");

    await test("Lists materials filtered by category", async () => {
      const res = await request("GET", "/api/materials", {
        token: adminToken,
        query: { batchId: batch.batchId, category: "SHORT_NOTE", limit: 100 },
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.json.data.length, 2, "two SHORT_NOTE materials were seeded");
      res.json.data.forEach((m) => assert.strictEqual(m.category, "SHORT_NOTE"));
    });

    await test("Lists materials filtered by content type", async () => {
      const res = await request("GET", "/api/materials", {
        token: adminToken,
        query: { batchId: batch.batchId, materialType: "IMAGE", limit: 100 },
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.json.data.length, 1);
      assert.strictEqual(res.json.data[0].materialType, "IMAGE");
    });

    await test("Combines category and type filters", async () => {
      const res = await request("GET", "/api/materials", {
        token: adminToken,
        query: {
          batchId: batch.batchId,
          category: "SHORT_NOTE",
          materialType: "TEXT",
          limit: 100,
        },
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.json.data.length, 1);
      assert.strictEqual(res.json.data[0].materialId, textMaterial.materialId);
    });

    await test("Rejects an unknown category filter", async () => {
      const res = await request("GET", "/api/materials", {
        token: adminToken,
        query: { category: "NOPE" },
      });
      assert.strictEqual(res.status, 400);
    });

    await test("Sorts by category", async () => {
      const res = await request("GET", "/api/materials", {
        token: adminToken,
        query: { batchId: batch.batchId, sortBy: "category", sortOrder: "asc", limit: 100 },
      });
      assert.strictEqual(res.status, 200);
      const cats = res.json.data.map((m) => m.category);
      assert.deepStrictEqual(cats, [...cats].sort(), "results must be ordered by category");
    });

    console.log("\n--- SECTION 4: Download & access control ---");

    await test("Admin download redirects to a working presigned R2 URL", async () => {
      const res = await request("GET", `/api/materials/${pdfMaterial.materialId}/download`, {
        token: adminToken,
      });
      assert.strictEqual(res.status, 302);
      assert.ok(res.location, "must send a Location header");
      assert.match(res.location, /X-Amz-Signature=/, "must be a presigned URL");

      const fetched = await fetch(res.location);
      assert.strictEqual(fetched.status, 200, "presigned URL must serve the object");
      const body = Buffer.from(await fetched.arrayBuffer());
      assert.strictEqual(body.subarray(0, 5).toString(), "%PDF-");
    });

    await test("LINK download redirects to the external URL untouched", async () => {
      const res = await request("GET", `/api/materials/${linkMaterial.materialId}/download`, {
        token: adminToken,
      });
      assert.strictEqual(res.status, 302);
      assert.strictEqual(res.location, "https://example.org/reference/");
    });

    await test("Admin can turn off student downloads", async () => {
      const res = await request("PATCH", `/api/materials/${pdfMaterial.materialId}`, {
        token: adminToken,
        form: buildForm({ allowDownload: "false" }),
      });
      assert.strictEqual(res.status, 200, JSON.stringify(res.json));
      assert.strictEqual(res.json.data.allowDownload, false);
    });

    await test("Admin still downloads a material with downloads blocked", async () => {
      const res = await request("GET", `/api/materials/${pdfMaterial.materialId}/download`, {
        token: adminToken,
      });
      assert.strictEqual(res.status, 302, "staff access is not governed by allowDownload");
    });

    await test("Download control is enforced for non-staff at the service layer", async () => {
      const materialService = require("../src/services/material.service");
      await assert.rejects(
        () =>
          materialService.getMaterialForDownload(pdfMaterial.materialId, { role: "STUDENT" }),
        (err) => err.statusCode === 403 && /disabled by the administrator/i.test(err.message)
      );
    });

    await test("Hidden material is refused to non-staff at the service layer", async () => {
      const materialService = require("../src/services/material.service");
      await request("PATCH", `/api/materials/${docMaterial.materialId}`, {
        token: adminToken,
        form: buildForm({ visibility: "HIDDEN", status: "INACTIVE" }),
      });
      await assert.rejects(
        () => materialService.getMaterialForDownload(docMaterial.materialId, { role: "STUDENT" }),
        (err) => err.statusCode === 403
      );
    });

    await test("Admin can turn student downloads back on", async () => {
      const res = await request("PATCH", `/api/materials/${pdfMaterial.materialId}`, {
        token: adminToken,
        form: buildForm({ allowDownload: "true" }),
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.json.data.allowDownload, true);
    });

    console.log("\n--- SECTION 5: Update ---");

    await test("Replacing a file uploads the new object and deletes the old one", async () => {
      const oldKey = storageService.extractKeyFromUrl(pdfMaterial.fileUrl);
      const newPdf = await pdfService.generateSummaryPdf({
        title: "Replacement",
        content: "- replaced content",
      });

      const res = await request("PATCH", `/api/materials/${pdfMaterial.materialId}`, {
        token: adminToken,
        form: buildForm({}, {
          buffer: newPdf,
          mimetype: "application/pdf",
          name: "statistics-v2.pdf",
        }),
      });

      assert.strictEqual(res.status, 200, JSON.stringify(res.json));
      const updated = res.json.data;
      trackR2(updated);
      const newKey = storageService.extractKeyFromUrl(updated.fileUrl);

      assert.notStrictEqual(newKey, oldKey, "a new object must be written");
      assert.strictEqual(updated.fileName, "statistics-v2.pdf");
      assert.strictEqual(await r2Exists(newKey), true, "new object must exist");
      assert.strictEqual(await r2Exists(oldKey), false, "old object must be removed");

      pdfMaterial = updated;
    });

    await test("Editing summary text regenerates the PDF and drops the previous one", async () => {
      const oldKey = storageService.extractKeyFromUrl(textMaterial.fileUrl);

      const res = await request("PATCH", `/api/materials/${textMaterial.materialId}`, {
        token: adminToken,
        form: buildForm({
          textContent: "Revised points:\n- New first point\n- New second point",
        }),
      });

      assert.strictEqual(res.status, 200, JSON.stringify(res.json));
      const updated = res.json.data;
      trackR2(updated);
      const newKey = storageService.extractKeyFromUrl(updated.fileUrl);

      assert.notStrictEqual(newKey, oldKey, "the PDF must be re-rendered");
      assert.match(updated.textContent, /New first point/);
      assert.strictEqual(await r2Exists(newKey), true);
      assert.strictEqual(await r2Exists(oldKey), false, "superseded PDF must be removed");

      textMaterial = updated;
    });

    await test("Changing a TEXT material's title re-renders the PDF heading", async () => {
      const oldKey = storageService.extractKeyFromUrl(textMaterial.fileUrl);
      const res = await request("PATCH", `/api/materials/${textMaterial.materialId}`, {
        token: adminToken,
        form: buildForm({ title: "Statistics Notes (2026 revision)" }),
      });
      assert.strictEqual(res.status, 200, JSON.stringify(res.json));
      const updated = res.json.data;
      trackR2(updated);
      assert.notStrictEqual(
        storageService.extractKeyFromUrl(updated.fileUrl),
        oldKey,
        "the printed title changed, so the PDF must be rebuilt"
      );
      textMaterial = updated;
    });

    await test("Category can be changed on an existing material", async () => {
      const res = await request("PATCH", `/api/materials/${imageMaterial.materialId}`, {
        token: adminToken,
        form: buildForm({ category: "GUIDELINE" }),
      });
      assert.strictEqual(res.status, 200, JSON.stringify(res.json));
      assert.strictEqual(res.json.data.category, "GUIDELINE");
      assert.strictEqual(res.json.data.materialType, "IMAGE", "type must be untouched");
    });

    await test("Converting a file material to LINK removes the stored object", async () => {
      const oldKey = storageService.extractKeyFromUrl(imageMaterial.fileUrl);
      const res = await request("PATCH", `/api/materials/${imageMaterial.materialId}`, {
        token: adminToken,
        form: buildForm({
          materialType: "LINK",
          fileUrl: "https://example.org/process-flow",
        }),
      });

      assert.strictEqual(res.status, 200, JSON.stringify(res.json));
      assert.strictEqual(res.json.data.materialType, "LINK");
      assert.strictEqual(res.json.data.fileName, null, "file metadata must be cleared");
      assert.strictEqual(await r2Exists(oldKey), false, "orphaned object must be removed");
      imageMaterial = res.json.data;
    });

    await test("Converting LINK back to a file type requires a file", async () => {
      const res = await request("PATCH", `/api/materials/${imageMaterial.materialId}`, {
        token: adminToken,
        form: buildForm({ materialType: "IMAGE" }),
      });
      assert.strictEqual(res.status, 400);
      assert.match(res.json.message, /File is required/i);
    });

    console.log("\n--- SECTION 6: Recordings isolation ---");

    let recordingId;
    await test("A VIDEO row is invisible to every materials endpoint", async () => {
      const recording = await prisma.lectureMaterial.create({
        data: {
          moduleId: moduleRow.moduleId,
          batchId: batch.batchId,
          materialType: "VIDEO",
          title: `Isolation Recording ${stamp}`,
          vimeoVideoId: "123456789",
          uploadedBy: adminUser.userId,
          status: "ACTIVE",
        },
      });
      recordingId = recording.materialId;

      const list = await request("GET", "/api/materials", {
        token: adminToken,
        query: { batchId: batch.batchId, limit: 100 },
      });
      assert.strictEqual(list.status, 200);
      assert.ok(
        !list.json.data.some((m) => m.materialId === recordingId),
        "recording must not appear in the materials list"
      );

      const detail = await request("GET", `/api/materials/${recordingId}`, {
        token: adminToken,
      });
      assert.strictEqual(detail.status, 400);
      assert.strictEqual(
        detail.json.message,
        "Video materials must be managed via the Recordings module"
      );

      const del = await request("DELETE", `/api/materials/${recordingId}`, {
        token: adminToken,
      });
      assert.strictEqual(del.status, 400, "materials API must not delete a recording");
    });

    await test("The Recordings API still sees its own row", async () => {
      const res = await request("GET", "/api/recordings", {
        token: adminToken,
        query: { search: `Isolation Recording ${stamp}` },
      });
      assert.strictEqual(res.status, 200, JSON.stringify(res.json));
      const rows = res.json.data?.recordings || res.json.data || [];
      const found = JSON.stringify(rows).includes(String(recordingId));
      assert.ok(found, "the recordings module must still list its row");
    });

    console.log("\n--- SECTION 7: Delete ---");

    await test("Deleting a material removes both the row and the R2 object", async () => {
      const key = storageService.extractKeyFromUrl(pdfMaterial.fileUrl);
      assert.strictEqual(await r2Exists(key), true, "precondition: object exists");

      const res = await request("DELETE", `/api/materials/${pdfMaterial.materialId}`, {
        token: adminToken,
      });
      assert.strictEqual(res.status, 200, JSON.stringify(res.json));

      const row = await prisma.lectureMaterial.findUnique({
        where: { materialId: pdfMaterial.materialId },
      });
      assert.strictEqual(row, null, "row must be gone");
      assert.strictEqual(await r2Exists(key), false, "object must be gone");

      createdMaterialIds.splice(createdMaterialIds.indexOf(pdfMaterial.materialId), 1);
    });

    await test("Deleting a LINK material leaves storage alone", async () => {
      const res = await request("DELETE", `/api/materials/${linkMaterial.materialId}`, {
        token: adminToken,
      });
      assert.strictEqual(res.status, 200);
      createdMaterialIds.splice(createdMaterialIds.indexOf(linkMaterial.materialId), 1);
    });

    if (recordingId) createdMaterialIds.push(recordingId);
  } finally {
    console.log("\n--- SECTION 8: Teardown ---");
    try {
      await prisma.lectureMaterial.deleteMany({
        where: { materialId: { in: createdMaterialIds } },
      });
      if (batch) await prisma.batch.deleteMany({ where: { batchId: batch.batchId } });
      if (otherBatch)
        await prisma.batch.deleteMany({ where: { batchId: otherBatch.batchId } });
      if (moduleRow)
        await prisma.module.deleteMany({ where: { moduleId: moduleRow.moduleId } });
      if (course) await prisma.course.deleteMany({ where: { courseId: course.courseId } });
      if (otherCourse)
        await prisma.course.deleteMany({ where: { courseId: otherCourse.courseId } });
      if (adminUser || studentUser) {
        await prisma.user.deleteMany({
          where: {
            userId: { in: [adminUser?.userId, studentUser?.userId].filter(Boolean) },
          },
        });
      }

      // Remove every object this run wrote, including any the API already dropped.
      let removed = 0;
      for (const key of r2KeysSeen) {
        await storageService.deleteFile(key);
        removed++;
      }
      console.log(`  🧹 Cleaned up ${createdMaterialIds.length} row(s) and ${removed} R2 object(s).`);
    } catch (err) {
      console.error("  ⚠️  Teardown problem:", err.message);
    }

    await stopServer();
    await prisma.$disconnect();
  }

  console.log("\n" + "=".repeat(80));
  console.log(`   MATERIAL INTEGRATION SUITE: ${passed} PASSED | ${failed} FAILED`);
  if (failures.length) console.log(`   Failed: ${failures.join(", ")}`);
  console.log("=".repeat(80));

  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error("Suite crashed:", err);
  process.exit(1);
});
