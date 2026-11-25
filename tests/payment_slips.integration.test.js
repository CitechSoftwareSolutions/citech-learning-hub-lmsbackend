/**
 * Payment slips, end to end, against a REAL PostgreSQL database.
 *
 * Unlike payment_handling.test.js (fully mocked), this exercises the real
 * Prisma queries, transactions and locks, the multipart upload, file storage
 * and access control.
 *
 * SAFETY: it only runs against a database on THIS machine. It seeds its own
 * rows (unique per run) and never touches anything else.
 *
 * Setup (once):
 *   docker run -d --name slips-test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=slips -p 55432:5432 postgres:16-alpine
 *   TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/slips npx prisma migrate deploy
 * Run:
 *   TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/slips npm run test:payments:db
 */
const assert = require("assert");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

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
  console.error(`Refusing to run: TEST_DATABASE_URL host "${host}" is not local. This suite only runs against a database on this machine.`);
  process.exit(1);
}

// Everything below must see the test database, never the one in .env
process.env.DATABASE_URL = TEST_URL;
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test-access-secret";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test-refresh-secret";
delete process.env.PAYMENT_GATEWAY;
const STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "citech-slips-"));
process.env.SLIP_STORAGE_DIR = STORAGE_DIR;
delete process.env.MAX_SLIP_SIZE_MB;
// This is a private local database, so R2 must not be used even if .env configures it
process.env.R2_ACCOUNT_ID = "";
process.env.R2_ACCESS_KEY_ID = "";
process.env.R2_SECRET_ACCESS_KEY = "";

require("nodemailer").createTestAccount = async () => {
  throw new Error("offline in tests");
};

const app = require("../src/app");
const prisma = require("../src/config/db");
const { createToken } = require("../src/middleware/auth.middleware");

/* ------------------------------------------------------------------ */
/* Sample files                                                         */
/* ------------------------------------------------------------------ */

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), Buffer.from("JFIF-slip-photo-data")]);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
const NOT_AN_IMAGE = Buffer.from("MZ\x90\x00\x03\x00\x00\x00this is an executable pretending to be a picture");

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                         */
/* ------------------------------------------------------------------ */

let server;
let base;

const tokenFor = (payload) => createToken(payload, process.env.JWT_ACCESS_SECRET);

function rawRequest(method, urlPath, { token, body, contentType } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const req = http.request(
      base + urlPath,
      {
        method,
        headers: {
          ...(data ? { "Content-Type": contentType || "application/json", "Content-Length": data.length } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buffer = Buffer.concat(chunks);
          let json = null;
          if ((res.headers["content-type"] || "").includes("application/json")) {
            try { json = JSON.parse(buffer.toString("utf8")); } catch { /* not json */ }
          }
          resolve({ status: res.statusCode, headers: res.headers, buffer, json });
        });
      }
    );
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

function multipart(fields, file) {
  const boundary = "----slipboundary" + crypto.randomBytes(8).toString("hex");
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (file) {
    parts.push(
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${file.field || "slip"}"; filename="${file.name}"\r\nContent-Type: ${file.type || "image/png"}\r\n\r\n`
        ),
        file.data,
        Buffer.from("\r\n"),
      ])
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  ❌ ${name}\n     ${(err.stack || err.message).split("\n").slice(0, 5).join("\n     ")}`);
  }
}
const expectStatus = (res, code, label = "") =>
  assert.strictEqual(res.status, code, `${label} expected ${code}, got ${res.status}: ${res.buffer.toString("utf8").slice(0, 300)}`);

/* ------------------------------------------------------------------ */
/* Seed                                                                 */
/* ------------------------------------------------------------------ */

const RUN = Date.now().toString(36);
const seed = {};

async function seedData() {
  const mkUser = (name, role) =>
    prisma.user.create({
      data: { fullName: name, email: `${name.toLowerCase().replace(/\s+/g, "-")}-${RUN}@slip.test`, passwordHash: "x", role, status: "ACTIVE" },
    });

  seed.admin = await mkUser("Admin Reviewer", "ADMIN");
  seed.admin2 = await mkUser("Admin Second", "ADMIN");
  const userA = await mkUser("Asiri Jayakodi", "STUDENT");
  const userB = await mkUser("Bimal Perera", "STUDENT");
  seed.studentA = await prisma.student.create({ data: { userId: userA.userId, studentCode: `STU-A-${RUN}` } });
  seed.studentB = await prisma.student.create({ data: { userId: userB.userId, studentCode: `STU-B-${RUN}` } });

  seed.c1 = await prisma.course.create({ data: { courseName: `Slip Course One ${RUN}`, price: "25000.00", durationWeeks: 12, status: "ACTIVE" } });
  seed.c2 = await prisma.course.create({ data: { courseName: `Slip Course Two ${RUN}`, price: "30000.00", durationWeeks: 12, status: "ACTIVE" } });
  const mkBatch = (courseId, name) =>
    prisma.batch.create({ data: { courseId, batchName: name, capacity: 50, accessStatus: "OPEN", status: "ACTIVE" } });
  seed.b1 = await mkBatch(seed.c1.courseId, `Batch One ${RUN}`);
  seed.b2 = await mkBatch(seed.c2.courseId, `Batch Two ${RUN}`);

  const mkEnrollment = (studentId, batchId) =>
    prisma.enrollment.create({ data: { studentId, batchId, accessStatus: "OPEN", status: "ACTIVE" } });
  seed.e1 = await mkEnrollment(seed.studentA.studentId, seed.b1.batchId); // A, course 1, NO plan
  seed.e2 = await mkEnrollment(seed.studentA.studentId, seed.b2.batchId); // A, course 2, 6 installments
  seed.e3 = await mkEnrollment(seed.studentB.studentId, seed.b1.batchId); // B, course 1, NO plan

  const plan = await prisma.paymentPlan.create({
    data: { courseId: seed.c2.courseId, planName: "Six installments", totalAmount: "30000.00", numInstallments: 6, status: "ACTIVE" },
  });
  seed.inst = {};
  const now = Date.now();
  for (let no = 1; no <= 6; no += 1) {
    seed.inst[no] = await prisma.paymentInstallment.create({
      data: {
        enrollmentId: seed.e2.enrollmentId,
        planId: plan.planId,
        installmentNo: no,
        amountDue: "5000.00",
        // installment 6 is already past due so the "overdue" bookkeeping has something to count
        dueDate: new Date(no === 6 ? now - 5 * 86400000 : now + no * 5 * 86400000),
        status: "UNPAID",
      },
    });
  }

  seed.tokens = {
    admin: tokenFor({ userId: seed.admin.userId, email: seed.admin.email, role: "ADMIN" }),
    admin2: tokenFor({ userId: seed.admin2.userId, email: seed.admin2.email, role: "ADMIN" }),
    a: tokenFor({ userId: userA.userId, email: userA.email, role: "STUDENT", studentId: seed.studentA.studentId }),
    b: tokenFor({ userId: userB.userId, email: userB.email, role: "STUDENT", studentId: seed.studentB.studentId }),
  };
}

const A = () => seed.studentA.studentId;
const B = () => seed.studentB.studentId;
const slipsUrl = (studentId) => `/api/students/${studentId}/payment-slips`;

function upload(studentId, token, fields, file) {
  const { body, contentType } = multipart(fields, file);
  return rawRequest("POST", slipsUrl(studentId), { token, body, contentType });
}
const png = (name = "transfer.png") => ({ name, data: PNG, type: "image/png" });

const storedFiles = () => fs.readdirSync(STORAGE_DIR);
const slipCount = () => prisma.paymentSlip.count();

/* ------------------------------------------------------------------ */

async function main() {
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  const origWarn = console.warn;
  const origError = console.error;
  console.warn = () => {};
  console.error = () => {};

  try {
    try {
      await prisma.paymentSlip.count();
    } catch (err) {
      process.stdout.write(`The payment_slips table is missing: run "npx prisma migrate deploy" against TEST_DATABASE_URL first.\n${err.message}\n`);
      process.exit(1);
    }
    await seedData();
    const { admin, a, b, admin2 } = seed.tokens;
    // The database keeps rows between runs, so counts are compared against these baselines
    const baseline = {
      slips: await slipCount(),
      pays: await prisma.payment.count(),
      slipRefs: await prisma.payment.count({ where: { transactionRef: { startsWith: "SLP-" } } }),
    };
    // Every list query is scoped to this run's own students (their codes contain RUN)
    const SCOPE = `search=${encodeURIComponent(RUN)}`;
    const slips = {}; // shared between tests

    console.log("\n=== Upload: validation ===");

    await test("students only: anonymous 401, admin 403, another student's URL 403", async () => {
      expectStatus(await upload(A(), null, { installmentId: seed.inst[1].installmentId }, png()), 401, "anon");
      expectStatus(await upload(A(), admin, { installmentId: seed.inst[1].installmentId }, png()), 403, "admin");
      expectStatus(await upload(A(), b, { installmentId: seed.inst[1].installmentId }, png()), 403, "other student");
    });

    await test("no file / empty file -> 400", async () => {
      expectStatus(await upload(A(), a, { installmentId: seed.inst[1].installmentId }), 400, "no file");
      expectStatus(await upload(A(), a, { installmentId: seed.inst[1].installmentId }, { name: "x.png", data: Buffer.alloc(0) }), 400, "empty");
    });

    await test("a file that is not an image/PDF is refused by its BYTES, whatever its name or claimed type -> 415", async () => {
      const res = await upload(A(), a, { installmentId: seed.inst[1].installmentId }, { name: "slip.png", type: "image/png", data: NOT_AN_IMAGE });
      expectStatus(res, 415);
      assert.match(res.json.message, /JPG, PNG, WEBP or PDF/);
      const html = Buffer.from("<html><script>alert(1)</script></html> padding padding");
      expectStatus(await upload(A(), a, { installmentId: seed.inst[1].installmentId }, { name: "slip.jpg", type: "image/jpeg", data: html }), 415, "html as jpg");
    });

    await test("too large -> 413 (limit read from MAX_SLIP_SIZE_MB)", async () => {
      process.env.MAX_SLIP_SIZE_MB = "0.001"; // ~1 KB
      const big = Buffer.concat([PNG, Buffer.alloc(4096, 1)]);
      const res = await upload(A(), a, { installmentId: seed.inst[1].installmentId }, { name: "big.png", data: big });
      delete process.env.MAX_SLIP_SIZE_MB;
      expectStatus(res, 413);
    });

    await test("must name exactly one target; bad ids; over-long note", async () => {
      expectStatus(await upload(A(), a, {}, png()), 400, "neither");
      expectStatus(await upload(A(), a, { installmentId: seed.inst[1].installmentId, enrollmentId: seed.e1.enrollmentId }, png()), 400, "both");
      expectStatus(await upload(A(), a, { installmentId: "abc" }, png()), 400, "bad id");
      expectStatus(await upload(A(), a, { installmentId: seed.inst[1].installmentId, note: "x".repeat(501) }, png()), 400, "long note");
      expectStatus(await upload(A(), a, { installmentId: seed.inst[1].installmentId }, { ...png(), field: "wrongfield" }), 400, "wrong field");
    });

    await test("nothing was stored or written by any rejected upload", async () => {
      assert.strictEqual(storedFiles().length, 0);
      assert.strictEqual(await slipCount(), baseline.slips);
      assert.strictEqual(await prisma.payment.count({ where: { transactionRef: { startsWith: "SLP-" } } }), baseline.slipRefs);
    });

    await test("someone else's installment / enrollment, or a missing one -> the same 404", async () => {
      const otherInst = await upload(B(), b, { installmentId: seed.inst[1].installmentId }, png());
      const missing = await upload(B(), b, { installmentId: 999999 }, png());
      const otherEnr = await upload(B(), b, { enrollmentId: seed.e1.enrollmentId }, png());
      expectStatus(otherInst, 404); expectStatus(missing, 404); expectStatus(otherEnr, 404);
      assert.strictEqual(otherInst.json.message, missing.json.message);
      assert.strictEqual(storedFiles().length, 0);
    });

    console.log("\n=== Upload: installment slip ===");

    await test("student A uploads a slip for installment 1 -> PENDING payment + stored file", async () => {
      const res = await upload(A(), a, { installmentId: seed.inst[1].installmentId, note: "Paid at Commercial Bank, ref 88213" }, png("../../evil name?.png"));
      expectStatus(res, 201);
      const d = res.json.data;
      slips.i1 = d;
      assert.strictEqual(d.status, "PENDING");
      assert.strictEqual(d.amount, 5000);                    // from the installment, not the client
      assert.strictEqual(d.target, "INSTALLMENT");
      assert.strictEqual(d.installmentNo, 1);
      assert.strictEqual(d.studentNote, "Paid at Commercial Bank, ref 88213");
      assert.strictEqual(d.mimeType, "image/png");
      assert.ok(!/[\\/<>?:]/.test(d.fileName), "display name must be sanitised: " + d.fileName);

      const payment = await prisma.payment.findUnique({ where: { paymentId: d.paymentId } });
      assert.strictEqual(payment.status, "PENDING");
      assert.strictEqual(payment.paymentMethod, "Bank Transfer");
      assert.match(payment.transactionRef, /^SLP-[0-9A-Z]+-[0-9A-F]{8}$/);
      assert.strictEqual(Number(payment.amount), 5000);
      const inst = await prisma.paymentInstallment.findUnique({ where: { installmentId: seed.inst[1].installmentId } });
      assert.strictEqual(inst.status, "UNPAID");             // not paid until approved
      assert.strictEqual(inst.paymentId, d.paymentId);       // but claimed by this slip

      const row = await prisma.paymentSlip.findUnique({ where: { slipId: d.slipId } });
      assert.match(row.fileKey, /^[a-f0-9]{32}\.png$/);
      assert.deepStrictEqual(fs.readFileSync(path.join(STORAGE_DIR, row.fileKey)), PNG);
      assert.strictEqual(row.installmentId, seed.inst[1].installmentId);
      assert.strictEqual(row.reviewedAt, null);
    });

    await test("a second slip for the same installment is refused while one awaits approval (409)", async () => {
      const res = await upload(A(), a, { installmentId: seed.inst[1].installmentId }, png());
      expectStatus(res, 409);
      assert.match(res.json.message, /awaiting approval/i);
      assert.strictEqual(await slipCount(), baseline.slips + 1);
      assert.strictEqual(storedFiles().length, 1);            // the refused file was not kept
    });

    await test("a pending slip is NOT auto-cancelled like an abandoned online checkout, however old it gets", async () => {
      process.env.PAYMENT_GATEWAY = "sandbox";
      await prisma.payment.update({ where: { paymentId: slips.i1.paymentId }, data: { paidAt: new Date(Date.now() - 3 * 86400000) } });
      const online = await rawRequest("POST", `/api/students/${A()}/installments/${seed.inst[1].installmentId}/pay`, { token: a });
      delete process.env.PAYMENT_GATEWAY;
      expectStatus(online, 409, "online");
      assert.match(online.json.message, /awaiting approval/i);
      const again = await upload(A(), a, { installmentId: seed.inst[1].installmentId }, png());
      expectStatus(again, 409, "second slip");
      const p = await prisma.payment.findUnique({ where: { paymentId: slips.i1.paymentId } });
      assert.strictEqual(p.status, "PENDING");                // still waiting for the admin
    });

    await test("PDF and JPEG slips are accepted too", async () => {
      const pdf = await upload(A(), a, { installmentId: seed.inst[2].installmentId }, { name: "slip.pdf", type: "application/pdf", data: PDF });
      expectStatus(pdf, 201, "pdf");
      slips.i2 = pdf.json.data;
      assert.strictEqual(pdf.json.data.mimeType, "application/pdf");
      const jpg = await upload(A(), a, { installmentId: seed.inst[3].installmentId }, { name: "photo.jpg", type: "image/jpeg", data: JPEG });
      expectStatus(jpg, 201, "jpeg");
      slips.i3 = jpg.json.data;
      assert.strictEqual(jpg.json.data.mimeType, "image/jpeg");
    });

    await test("two simultaneous uploads for the same installment: exactly one wins, no orphan payment or file", async () => {
      const before = { slips: await slipCount(), files: storedFiles().length, pays: await prisma.payment.count() };
      const [x, y] = await Promise.all([
        upload(A(), a, { installmentId: seed.inst[4].installmentId }, png("one.png")),
        upload(A(), a, { installmentId: seed.inst[4].installmentId }, png("two.png")),
      ]);
      assert.deepStrictEqual([x.status, y.status].sort(), [201, 409], `${x.status}/${y.status}`);
      assert.strictEqual(await slipCount(), before.slips + 1);
      assert.strictEqual(await prisma.payment.count(), before.pays + 1);
      assert.strictEqual(storedFiles().length, before.files + 1);   // the loser's file was cleaned up
      slips.i4 = [x, y].find((r) => r.status === 201).json.data;
    });

    console.log("\n=== Upload: course fee slip (no installment plan) ===");

    await test("fee slip for a course with no plan pays the balance", async () => {
      const res = await upload(A(), a, { enrollmentId: seed.e1.enrollmentId, note: "Full fee" }, png());
      expectStatus(res, 201);
      slips.fee = res.json.data;
      assert.strictEqual(res.json.data.target, "COURSE_FEE");
      assert.strictEqual(res.json.data.amount, 25000);
      assert.strictEqual(res.json.data.installmentId, null);
    });

    await test("fee slip: a second one is refused; a course WITH a plan must use installments", async () => {
      expectStatus(await upload(A(), a, { enrollmentId: seed.e1.enrollmentId }, png()), 409, "duplicate");
      const planned = await upload(A(), a, { enrollmentId: seed.e2.enrollmentId }, png());
      expectStatus(planned, 409, "planned course");
      assert.match(planned.json.message, /installment plan/i);
    });

    await test("two simultaneous fee slips: exactly one wins (advisory lock), no orphan rows or files", async () => {
      const before = { slips: await slipCount(), files: storedFiles().length, pays: await prisma.payment.count() };
      const [x, y] = await Promise.all([
        upload(B(), b, { enrollmentId: seed.e3.enrollmentId }, png("one.png")),
        upload(B(), b, { enrollmentId: seed.e3.enrollmentId }, png("two.png")),
      ]);
      assert.deepStrictEqual([x.status, y.status].sort(), [201, 409], `${x.status}/${y.status}`);
      assert.strictEqual(await slipCount(), before.slips + 1);
      assert.strictEqual(await prisma.payment.count(), before.pays + 1);
      assert.strictEqual(storedFiles().length, before.files + 1);
      slips.feeB = [x, y].find((r) => r.status === 201).json.data;
    });

    await test("an online payment attempt for that course is refused while its slip waits", async () => {
      process.env.PAYMENT_GATEWAY = "sandbox";
      const res = await rawRequest("POST", `/api/students/${B()}/enrollments/${seed.e3.enrollmentId}/pay`, { token: b });
      delete process.env.PAYMENT_GATEWAY;
      expectStatus(res, 409);
      assert.match(res.json.message, /awaiting approval/i);
    });

    console.log("\n=== Listing & file access ===");

    await test("a student sees only their own slips, with status", async () => {
      const mine = await rawRequest("GET", slipsUrl(A()), { token: a });
      expectStatus(mine, 200);
      const ids = mine.json.data.map((s) => s.slipId).sort();
      assert.deepStrictEqual(ids, [slips.i1.slipId, slips.i2.slipId, slips.i3.slipId, slips.i4.slipId, slips.fee.slipId].sort());
      assert.ok(mine.json.data.every((s) => s.status === "PENDING"));
      assert.ok(mine.json.data.every((s) => !("student" in s) && !("transactionRef" in s)), "students do not get admin fields");
      const theirs = await rawRequest("GET", slipsUrl(B()), { token: b });
      assert.deepStrictEqual(theirs.json.data.map((s) => s.slipId), [slips.feeB.slipId]);
      expectStatus(await rawRequest("GET", slipsUrl(A()), { token: b }), 403, "b reading a's list");
      expectStatus(await rawRequest("GET", slipsUrl(A())), 401, "anon");
      expectStatus(await rawRequest("GET", slipsUrl(A()), { token: admin }), 403, "admin uses the admin endpoint");
    });

    await test("the file: owner and admin can open it (right type, private headers); other students and anonymous cannot", async () => {
      const own = await rawRequest("GET", `/api/payment-slips/${slips.i1.slipId}/file`, { token: a });
      expectStatus(own, 200);
      assert.strictEqual(own.headers["content-type"], "image/png");
      assert.strictEqual(own.headers["x-content-type-options"], "nosniff");
      assert.match(own.headers["cache-control"], /no-store/);
      assert.match(own.headers["content-disposition"], /^inline; filename="[^"]*"; filename\*=UTF-8''/);
      assert.deepStrictEqual(own.buffer, PNG);
      const adm = await rawRequest("GET", `/api/payment-slips/${slips.i1.slipId}/file`, { token: admin });
      expectStatus(adm, 200);
      assert.deepStrictEqual(adm.buffer, PNG);
      const pdf = await rawRequest("GET", `/api/payment-slips/${slips.i2.slipId}/file`, { token: admin });
      assert.strictEqual(pdf.headers["content-type"], "application/pdf");
      expectStatus(await rawRequest("GET", `/api/payment-slips/${slips.i1.slipId}/file`, { token: b }), 404, "other student");
      expectStatus(await rawRequest("GET", `/api/payment-slips/${slips.i1.slipId}/file`), 401, "anon");
      expectStatus(await rawRequest("GET", `/api/payment-slips/999999/file`, { token: admin }), 404, "missing");
      expectStatus(await rawRequest("GET", `/api/payment-slips/abc/file`, { token: admin }), 400, "bad id");
    });

    await test("admin list: counts, status filter, search by student / code / reference, course and batch filters, paging", async () => {
      const all = await rawRequest("GET", `/api/payment-slips?${SCOPE}&limit=100`, { token: admin });
      expectStatus(all, 200);
      assert.strictEqual(all.json.counts.ALL, 6);
      assert.strictEqual(all.json.counts.PENDING, 6);
      assert.strictEqual(all.json.counts.APPROVED, 0);
      const s = all.json.data.find((x) => x.slipId === slips.i1.slipId);
      assert.strictEqual(s.student.fullName, "Asiri Jayakodi");
      assert.strictEqual(s.student.studentCode, `STU-A-${RUN}`);
      assert.strictEqual(s.course.courseName, `Slip Course Two ${RUN}`);
      assert.strictEqual(s.batch.batchName, `Batch Two ${RUN}`);
      assert.strictEqual(s.installmentNo, 1);
      assert.match(s.transactionRef, /^SLP-/);
      // newest first
      const times = all.json.data.map((x) => new Date(x.uploadedAt).getTime());
      assert.deepStrictEqual(times, [...times].sort((p, q) => q - p));

      const byName = await rawRequest("GET", `/api/payment-slips?search=${encodeURIComponent(`Bimal Perera`)}&courseId=${seed.c1.courseId}`, { token: admin });
      assert.deepStrictEqual(byName.json.data.map((x) => x.slipId), [slips.feeB.slipId]);
      const byCode = await rawRequest("GET", `/api/payment-slips?search=${encodeURIComponent(`STU-B-${RUN}`)}`, { token: admin });
      assert.strictEqual(byCode.json.data.length, 1);
      const byRef = await rawRequest("GET", `/api/payment-slips?search=${encodeURIComponent(s.transactionRef)}`, { token: admin });
      assert.deepStrictEqual(byRef.json.data.map((x) => x.slipId), [slips.i1.slipId]);
      const byCourse = await rawRequest("GET", `/api/payment-slips?courseId=${seed.c1.courseId}`, { token: admin });
      assert.strictEqual(byCourse.json.data.length, 2);      // the two fee slips
      assert.strictEqual(byCourse.json.counts.ALL, 2);       // counts follow the course filter
      const byBatch = await rawRequest("GET", `/api/payment-slips?batchId=${seed.b2.batchId}`, { token: admin });
      assert.strictEqual(byBatch.json.data.length, 4);
      const page = await rawRequest("GET", `/api/payment-slips?${SCOPE}&limit=2&page=2`, { token: admin });
      assert.strictEqual(page.json.data.length, 2);
      assert.deepStrictEqual(page.json.pagination, { total: 6, page: 2, limit: 2, totalPages: 3 });
      const none = await rawRequest("GET", `/api/payment-slips?${SCOPE}&status=APPROVED`, { token: admin });
      assert.strictEqual(none.json.data.length, 0);
      expectStatus(await rawRequest("GET", "/api/payment-slips?status=WHATEVER", { token: admin }), 400);
      expectStatus(await rawRequest("GET", "/api/payment-slips"), 401, "anon");
      expectStatus(await rawRequest("GET", "/api/payment-slips", { token: a }), 403, "student");
    });

    console.log("\n=== Admin review ===");

    await test("only admins can approve or reject", async () => {
      expectStatus(await rawRequest("POST", `/api/payment-slips/${slips.i1.slipId}/approve`, { token: a, body: {} }), 403);
      expectStatus(await rawRequest("POST", `/api/payment-slips/${slips.i1.slipId}/reject`, { token: a, body: { reason: "no" } }), 403);
      expectStatus(await rawRequest("POST", `/api/payment-slips/${slips.i1.slipId}/approve`, { body: {} }), 401);
      const p = await prisma.payment.findUnique({ where: { paymentId: slips.i1.paymentId } });
      assert.strictEqual(p.status, "PENDING");
    });

    await test("APPROVE: payment becomes SUCCESS, installment PAID, reviewer + time recorded", async () => {
      const res = await rawRequest("POST", `/api/payment-slips/${slips.i1.slipId}/approve`, { token: admin, body: { note: "Matches bank statement" } });
      expectStatus(res, 200);
      assert.strictEqual(res.json.data.status, "APPROVED");
      assert.strictEqual(res.json.data.reviewNote, "Matches bank statement");
      assert.strictEqual(res.json.data.reviewedBy.fullName, "Admin Reviewer");
      assert.strictEqual(res.json.alreadyReviewed, false);
      const p = await prisma.payment.findUnique({ where: { paymentId: slips.i1.paymentId } });
      assert.strictEqual(p.status, "SUCCESS");
      assert.ok(p.paidAt.getTime() > Date.now() - 60000, "paidAt is the approval time");
      const inst = await prisma.paymentInstallment.findUnique({ where: { installmentId: seed.inst[1].installmentId } });
      assert.strictEqual(inst.status, "PAID");
      assert.strictEqual(inst.paymentId, slips.i1.paymentId);
      const row = await prisma.paymentSlip.findUnique({ where: { slipId: slips.i1.slipId } });
      assert.strictEqual(row.reviewedBy, seed.admin.userId);
      assert.ok(row.reviewedAt);
    });

    await test("approving is idempotent; rejecting an approved slip is refused; the student sees APPROVED", async () => {
      const again = await rawRequest("POST", `/api/payment-slips/${slips.i1.slipId}/approve`, { token: admin2, body: {} });
      expectStatus(again, 200);
      assert.strictEqual(again.json.alreadyReviewed, true);
      const row = await prisma.paymentSlip.findUnique({ where: { slipId: slips.i1.slipId } });
      assert.strictEqual(row.reviewedBy, seed.admin.userId);       // the first reviewer is kept
      const rej = await rawRequest("POST", `/api/payment-slips/${slips.i1.slipId}/reject`, { token: admin, body: { reason: "changed my mind" } });
      expectStatus(rej, 409);
      const mine = await rawRequest("GET", slipsUrl(A()), { token: a });
      assert.strictEqual(mine.json.data.find((s) => s.slipId === slips.i1.slipId).status, "APPROVED");
      // and the installment can no longer be paid again
      expectStatus(await upload(A(), a, { installmentId: seed.inst[1].installmentId }, png()), 409, "already paid");
    });

    await test("REJECT needs a reason; then the payment FAILS and the installment is released", async () => {
      expectStatus(await rawRequest("POST", `/api/payment-slips/${slips.i2.slipId}/reject`, { token: admin, body: {} }), 400, "no reason");
      expectStatus(await rawRequest("POST", `/api/payment-slips/${slips.i2.slipId}/reject`, { token: admin, body: { reason: "  " } }), 400, "blank");
      expectStatus(await rawRequest("POST", `/api/payment-slips/${slips.i2.slipId}/reject`, { token: admin, body: { reason: "x".repeat(501) } }), 400, "too long");
      const res = await rawRequest("POST", `/api/payment-slips/${slips.i2.slipId}/reject`, { token: admin, body: { reason: "Amount does not match the installment" } });
      expectStatus(res, 200);
      assert.strictEqual(res.json.data.status, "REJECTED");
      assert.strictEqual(res.json.data.reviewNote, "Amount does not match the installment");
      const p = await prisma.payment.findUnique({ where: { paymentId: slips.i2.paymentId } });
      assert.strictEqual(p.status, "FAILED");
      const inst = await prisma.paymentInstallment.findUnique({ where: { installmentId: seed.inst[2].installmentId } });
      assert.strictEqual(inst.status, "UNPAID");
      assert.strictEqual(inst.paymentId, null);                      // released
      const mine = await rawRequest("GET", slipsUrl(A()), { token: a });
      const s = mine.json.data.find((x) => x.slipId === slips.i2.slipId);
      assert.strictEqual(s.status, "REJECTED");
      assert.strictEqual(s.reviewNote, "Amount does not match the installment");
    });

    await test("a rejected slip cannot be approved later; the student uploads a new one instead", async () => {
      const res = await rawRequest("POST", `/api/payment-slips/${slips.i2.slipId}/approve`, { token: admin, body: {} });
      expectStatus(res, 409);
      assert.match(res.json.message, /already rejected/i);
      const fresh = await upload(A(), a, { installmentId: seed.inst[2].installmentId, note: "Corrected slip" }, png("second.png"));
      expectStatus(fresh, 201);
      slips.i2b = fresh.json.data;
      const ok = await rawRequest("POST", `/api/payment-slips/${slips.i2b.slipId}/approve`, { token: admin, body: {} });
      expectStatus(ok, 200);
      const inst = await prisma.paymentInstallment.findUnique({ where: { installmentId: seed.inst[2].installmentId } });
      assert.strictEqual(inst.status, "PAID");
    });

    await test("approving is refused when the installment was settled another way meanwhile (no double counting)", async () => {
      // Admin records a cash payment for installment 3 through the existing endpoint
      const cash = await rawRequest("POST", "/api/payments", {
        token: admin,
        body: { enrollmentId: seed.e2.enrollmentId, amount: 5000, paymentMethod: "Cash", transactionRef: `CASH-${RUN}`, installmentIds: [seed.inst[3].installmentId] },
      });
      expectStatus(cash, 201, "admin payment");
      const res = await rawRequest("POST", `/api/payment-slips/${slips.i3.slipId}/approve`, { token: admin, body: {} });
      expectStatus(res, 409);
      assert.match(res.json.message, /another way/i);
      const p = await prisma.payment.findUnique({ where: { paymentId: slips.i3.paymentId } });
      assert.strictEqual(p.status, "PENDING");                       // unchanged: nothing was double counted
      // the admin can still reject the redundant slip
      expectStatus(await rawRequest("POST", `/api/payment-slips/${slips.i3.slipId}/reject`, { token: admin, body: { reason: "Already paid in cash" } }), 200);
      const inst = await prisma.paymentInstallment.findUnique({ where: { installmentId: seed.inst[3].installmentId } });
      assert.strictEqual(inst.status, "PAID");                       // and the cash payment's PAID status survives
    });

    await test("two admins approving at once: one applies, the other sees it already done", async () => {
      const [x, y] = await Promise.all([
        rawRequest("POST", `/api/payment-slips/${slips.i4.slipId}/approve`, { token: admin, body: {} }),
        rawRequest("POST", `/api/payment-slips/${slips.i4.slipId}/approve`, { token: admin2, body: {} }),
      ]);
      expectStatus(x, 200); expectStatus(y, 200);
      assert.deepStrictEqual([x.json.alreadyReviewed, y.json.alreadyReviewed].sort(), [false, true]);
      const p = await prisma.payment.findUnique({ where: { paymentId: slips.i4.paymentId } });
      assert.strictEqual(p.status, "SUCCESS");
    });

    await test("approve and reject at the same moment: exactly one wins", async () => {
      const up = await upload(A(), a, { installmentId: seed.inst[5].installmentId }, png());
      expectStatus(up, 201);
      const slip = up.json.data;
      const [ap, rj] = await Promise.all([
        rawRequest("POST", `/api/payment-slips/${slip.slipId}/approve`, { token: admin, body: {} }),
        rawRequest("POST", `/api/payment-slips/${slip.slipId}/reject`, { token: admin2, body: { reason: "Blurry" } }),
      ]);
      const statuses = [ap.status, rj.status].sort();
      const final = await prisma.payment.findUnique({ where: { paymentId: slip.paymentId } });
      const inst = await prisma.paymentInstallment.findUnique({ where: { installmentId: seed.inst[5].installmentId } });
      if (final.status === "SUCCESS") {
        assert.strictEqual(inst.status, "PAID");
        assert.strictEqual(ap.status, 200); assert.strictEqual(rj.status, 409);
      } else {
        assert.strictEqual(final.status, "FAILED");
        assert.strictEqual(inst.status, "UNPAID"); assert.strictEqual(inst.paymentId, null);
        assert.strictEqual(rj.status, 200); assert.strictEqual(ap.status, 409);
      }
      assert.ok(statuses.includes(200) && statuses.includes(409), `statuses ${statuses}`);
    });

    await test("fee slip approved -> the course fee counts as paid; further slips are refused", async () => {
      const res = await rawRequest("POST", `/api/payment-slips/${slips.fee.slipId}/approve`, { token: admin, body: {} });
      expectStatus(res, 200);
      const p = await prisma.payment.findUnique({ where: { paymentId: slips.fee.paymentId } });
      assert.strictEqual(p.status, "SUCCESS");
      assert.strictEqual(Number(p.amount), 25000);
      const more = await upload(A(), a, { enrollmentId: seed.e1.enrollmentId }, png());
      expectStatus(more, 409);
      assert.match(more.json.message, /paid in full/i);
    });

    await test("a partly paid course only asks for the remaining balance", async () => {
      // Student B has a 10,000 payment already recorded; their fee slip is rejected so they can try again
      await rawRequest("POST", `/api/payment-slips/${slips.feeB.slipId}/reject`, { token: admin, body: { reason: "Wrong account" } });
      await prisma.payment.create({ data: { enrollmentId: seed.e3.enrollmentId, amount: "10000.00", paymentMethod: "Cash", transactionRef: `PART-${RUN}`, status: "SUCCESS" } });
      const res = await upload(B(), b, { enrollmentId: seed.e3.enrollmentId }, png());
      expectStatus(res, 201);
      assert.strictEqual(res.json.data.amount, 15000);
      slips.feeB2 = res.json.data;
    });

    console.log("\n=== Real-database behaviour of the payment flows ===");

    await test("sandbox online payment of an installment works on the real database (and is idempotent)", async () => {
      process.env.PAYMENT_GATEWAY = "sandbox";
      const res = await rawRequest("POST", `/api/students/${A()}/installments/${seed.inst[6].installmentId}/pay`, { token: a });
      delete process.env.PAYMENT_GATEWAY;
      expectStatus(res, 201);
      assert.strictEqual(res.json.data.completed, true);
      const inst = await prisma.paymentInstallment.findUnique({ where: { installmentId: seed.inst[6].installmentId } });
      assert.strictEqual(inst.status, "PAID");
      const p = await prisma.payment.findUnique({ where: { paymentId: res.json.data.paymentId } });
      assert.strictEqual(p.status, "SUCCESS");
      assert.strictEqual(p.paymentMethod, "Online");
      const paymentService = require("../src/services/payment.service");
      await paymentService.settlePayment(p.paymentId, "SUCCESS");
      await paymentService.settlePayment(p.paymentId, "FAILED");     // a late contradictory event is ignored
      assert.strictEqual((await prisma.payment.findUnique({ where: { paymentId: p.paymentId } })).status, "SUCCESS");
    });

    await test("two simultaneous online fee payments (advisory lock): one wins", async () => {
      process.env.PAYMENT_GATEWAY = "sandbox";
      // fresh enrollment for student B with no payments at all
      const c3 = await prisma.course.create({ data: { courseName: `Slip Course Three ${RUN}`, price: "9000.00", durationWeeks: 4, status: "ACTIVE" } });
      const b3 = await prisma.batch.create({ data: { courseId: c3.courseId, batchName: `Batch Three ${RUN}`, capacity: 10, accessStatus: "OPEN", status: "ACTIVE" } });
      const e4 = await prisma.enrollment.create({ data: { studentId: B(), batchId: b3.batchId, accessStatus: "OPEN", status: "ACTIVE" } });
      const gw = require("../src/services/paymentGateway.service").getGateway();
      const original = gw.createCheckout;
      gw.createCheckout = async () => ({ checkoutUrl: "https://pay.example.com/c/x" });   // stays PENDING
      const [x, y] = await Promise.all([
        rawRequest("POST", `/api/students/${B()}/enrollments/${e4.enrollmentId}/pay`, { token: b }),
        rawRequest("POST", `/api/students/${B()}/enrollments/${e4.enrollmentId}/pay`, { token: b }),
      ]);
      gw.createCheckout = original;
      delete process.env.PAYMENT_GATEWAY;
      assert.deepStrictEqual([x.status, y.status].sort(), [201, 409], `${x.status}/${y.status}`);
      assert.strictEqual(await prisma.payment.count({ where: { enrollmentId: e4.enrollmentId } }), 1);
    });

    await test("admin summary endpoints agree with the database", async () => {
      const dbCollected = await prisma.payment.aggregate({
        where: { status: "SUCCESS", enrollment: { batch: { courseId: seed.c2.courseId } } },
        _sum: { amount: true }, _count: { _all: true },
      });
      const summary = await rawRequest("GET", `/api/payments/summary?courseId=${seed.c2.courseId}`, { token: admin });
      expectStatus(summary, 200);
      assert.strictEqual(summary.json.data.collected.amount, Number(dbCollected._sum.amount));
      assert.strictEqual(summary.json.data.collected.count, dbCollected._count._all);
      // installments 1,2,3,4 (approved / cash), 5 (race, either way) and 6 (online) - only 5 may still be unpaid
      const unpaid = await prisma.paymentInstallment.count({ where: { enrollmentId: seed.e2.enrollmentId, status: { not: "PAID" } } });
      const shown = summary.json.data.upcoming.count + summary.json.data.overdue.count;
      assert.strictEqual(shown, unpaid);

      const batches = await rawRequest("GET", `/api/payments/batch-summary?courseId=${seed.c2.courseId}`, { token: admin });
      expectStatus(batches, 200);
      const row = batches.json.data.find((r) => r.batchId === seed.b2.batchId);
      assert.strictEqual(row.enrolledStudents, 1);
      assert.strictEqual(row.collectedAmount, Number(dbCollected._sum.amount));

      const methods = await rawRequest("GET", "/api/payments/methods", { token: admin });
      const labels = methods.json.data.map((m) => m.label);
      assert.ok(labels.includes("Bank Transfer") && labels.includes("Online") && labels.includes("Cash"));
      assert.ok(methods.json.data.find((m) => m.label === "Bank Transfer").count >= 1);
    });

    console.log("\n=== Storage safety ===");

    await test("a slip whose file has gone missing answers 404, not a crash", async () => {
      const row = await prisma.paymentSlip.findUnique({ where: { slipId: slips.feeB2.slipId } });
      fs.unlinkSync(path.join(STORAGE_DIR, row.fileKey));
      const res = await rawRequest("GET", `/api/payment-slips/${slips.feeB2.slipId}/file`, { token: admin });
      expectStatus(res, 404);
      assert.match(res.json.message, /no longer available/i);
    });

    await test("a tampered file key can never escape the storage folder (path traversal)", async () => {
      const victim = path.join(os.tmpdir(), `secret-${RUN}.txt`);
      fs.writeFileSync(victim, "top secret");
      for (const key of ["../../../../etc/passwd", `..\\..\\${path.basename(victim)}`, victim, "a".repeat(32) + ".exe", "../" + "a".repeat(32) + ".png"]) {
        await prisma.paymentSlip.update({ where: { slipId: slips.feeB2.slipId }, data: { fileKey: key } });
        const res = await rawRequest("GET", `/api/payment-slips/${slips.feeB2.slipId}/file`, { token: admin });
        assert.strictEqual(res.status, 400, `key ${key} -> ${res.status}`);
        assert.ok(!res.buffer.toString().includes("top secret"));
      }
      fs.unlinkSync(victim);
    });

    await test("deleting a payment removes its slip row (cascade)", async () => {
      const before = await slipCount();
      await prisma.payment.delete({ where: { paymentId: slips.feeB2.paymentId } });
      assert.strictEqual(await slipCount(), before - 1);
    });

    console.log("\n=== Registration saves the payment plan ===");

    const regEmail = (tag) => `reg-${tag}-${RUN}@reg.test`;
    const register = (tag, extra = {}, token) =>
      rawRequest("POST", "/api/students/register", {
        token,
        body: {
          fullName: `Reg ${tag}`,
          email: regEmail(tag),
          password: "password123",
          studentCode: `REG-${tag}-${RUN}`.toUpperCase(),
          courseId: seed.c1.courseId,
          batchId: seed.b1.batchId,
          enrollmentType: "BATCH",
          ...extra,
        },
      });
    const userExists = async (tag) => (await prisma.user.count({ where: { email: regEmail(tag) } })) > 0;
    const installmentsOf = async (tag) =>
      prisma.paymentInstallment.findMany({
        where: { enrollment: { student: { user: { email: regEmail(tag) } } } },
        orderBy: { installmentNo: "asc" },
        include: { plan: true },
      });
    const isoDay = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);

    await test("installments are saved with the enrollment, numbered by due date, and add up to the fee", async () => {
      const res = await register("inst", {
        paymentPlan: {
          type: "INSTALLMENTS",
          applyScope: "INDIVIDUAL",
          installments: [
            // deliberately out of order, with a label the database has no column for
            { installmentNo: 1, amount: "10000.00", dueDate: isoDay(60), periodLabel: "Last" },
            { installmentNo: 2, amount: 5000, dueDate: isoDay(2), periodLabel: "Deposit" },
            { installmentNo: 3, amount: "10000", dueDate: isoDay(30), periodLabel: "Middle" },
          ],
        },
      });
      expectStatus(res, 201);
      assert.strictEqual(res.json.data.paymentPlan.saved, true);
      assert.strictEqual(res.json.data.paymentPlan.installments, 3);

      const rows = await installmentsOf("inst");
      assert.deepStrictEqual(rows.map((r) => r.installmentNo), [1, 2, 3]);
      assert.deepStrictEqual(rows.map((r) => Number(r.amountDue)), [5000, 10000, 10000], "sorted by due date");
      assert.ok(rows.every((r) => r.status === "UNPAID" && r.paymentId === null));
      assert.ok(rows[0].dueDate < rows[1].dueDate && rows[1].dueDate < rows[2].dueDate);
      assert.strictEqual(rows[0].plan.planName, "3 Installments");
      assert.strictEqual(Number(rows[0].plan.totalAmount), 25000);
      assert.strictEqual(rows[0].plan.courseId, seed.c1.courseId);
    });

    await test("the student sees the schedule, and can pay it by bank slip", async () => {
      const res = await register("view", {
        paymentPlan: {
          type: "INSTALLMENTS",
          installments: [
            { amount: "12500", dueDate: isoDay(2) },
            { amount: "12500", dueDate: isoDay(30) },
          ],
        },
      });
      expectStatus(res, 201);
      const token = res.json.data.accessToken;
      const studentId = res.json.data.student.studentId;

      const me = await rawRequest("GET", `/api/students/${studentId}`, { token });
      expectStatus(me, 200);
      const enrollments = me.json.data.enrollments;
      assert.strictEqual(enrollments.length, 1);
      const listed = (enrollments[0].paymentInstallments || []).map((i) => Number(i.amountDue));
      assert.deepStrictEqual(listed, [12500, 12500]);

      const first = (await installmentsOf("view"))[0];
      const up = await upload(studentId, token, { installmentId: first.installmentId }, png());
      expectStatus(up, 201);
      const after = await installmentsOf("view");
      assert.strictEqual(after[0].status, "UNPAID", "still unpaid until an admin approves");
      assert.ok(after[0].paymentId, "but claimed by the pending slip payment");
    });

    await test("identical plans share one plan row (it is only a label); each student keeps their own installments", async () => {
      const plan = { type: "INSTALLMENTS", installments: [{ amount: "20000", dueDate: isoDay(5) }, { amount: "5000", dueDate: isoDay(35) }] };
      expectStatus(await register("share1", { paymentPlan: plan }), 201);
      expectStatus(await register("share2", { paymentPlan: plan }), 201);
      const one = await installmentsOf("share1");
      const two = await installmentsOf("share2");
      assert.strictEqual(one[0].planId, two[0].planId);
      assert.notStrictEqual(one[0].enrollmentId, two[0].enrollmentId);
    });

    await test("full payment stores one installment for the whole fee, due on the chosen deadline", async () => {
      const res = await register("full", { paymentPlan: { type: "FULL", deadline: "14_DAYS", applyScope: "INDIVIDUAL" } });
      expectStatus(res, 201);
      const rows = await installmentsOf("full");
      assert.strictEqual(rows.length, 1);
      assert.strictEqual(Number(rows[0].amountDue), 25000);
      assert.strictEqual(rows[0].plan.planName, "Full Payment");
      const days = Math.round((rows[0].dueDate.getTime() - Date.now()) / 86400000);
      assert.ok(days >= 13 && days <= 14, `due in ${days} days`);

      const custom = await register("fullcustom", { paymentPlan: { type: "FULL", deadline: isoDay(40) } });
      expectStatus(custom, 201);
      assert.strictEqual((await installmentsOf("fullcustom"))[0].dueDate.toISOString().slice(0, 10), isoDay(40));
    });

    await test("a plan that does not match the course fee is refused, and NOTHING is created", async () => {
      const usersBefore = await prisma.user.count();
      const short = await register("short", {
        paymentPlan: { type: "INSTALLMENTS", installments: [{ amount: "10000", dueDate: isoDay(5) }, { amount: "10000", dueDate: isoDay(35) }] },
      });
      expectStatus(short, 400);
      assert.match(short.json.message, /add up to 20,000\.00 but the course fee is 25,000\.00/);
      const over = await register("over", {
        paymentPlan: { type: "INSTALLMENTS", installments: [{ amount: "30000", dueDate: isoDay(5) }] },
      });
      expectStatus(over, 400);
      assert.strictEqual(await prisma.user.count(), usersBefore);
      assert.strictEqual(await userExists("short"), false);
      assert.strictEqual(await userExists("over"), false);
    });

    await test("malformed plans are refused with 400 and register no one", async () => {
      const cases = {
        badtype: { type: "MONTHLY" },
        noinst: { type: "INSTALLMENTS", installments: [] },
        toomany: { type: "INSTALLMENTS", installments: Array.from({ length: 25 }, () => ({ amount: "1000", dueDate: isoDay(5) })) },
        baddate: { type: "INSTALLMENTS", installments: [{ amount: "25000", dueDate: "2026-02-31" }] },
        nodate: { type: "INSTALLMENTS", installments: [{ amount: "25000" }] },
        farfuture: { type: "INSTALLMENTS", installments: [{ amount: "25000", dueDate: "2099-01-01" }] },
        negative: { type: "INSTALLMENTS", installments: [{ amount: "-5", dueDate: isoDay(5) }, { amount: "25005", dueDate: isoDay(6) }] },
        text: { type: "INSTALLMENTS", installments: [{ amount: "lots", dueDate: isoDay(5) }] },
        fraction: { type: "INSTALLMENTS", installments: [{ amount: "12500.005", dueDate: isoDay(5) }, { amount: "12499.995", dueDate: isoDay(6) }] },
        nodeadline: { type: "FULL" },
        customempty: { type: "FULL", deadline: "CUSTOM" },
        junkdeadline: { type: "FULL", deadline: "soon" },
        notobject: "FULL",
      };
      for (const [tag, paymentPlan] of Object.entries(cases)) {
        const res = await register(tag, { paymentPlan });
        expectStatus(res, 400, tag);
        assert.strictEqual(await userExists(tag), false, `${tag} must not register anyone`);
      }
    });

    await test("no plan on the form -> registers exactly as before, nothing billed", async () => {
      const res = await register("noplan");
      expectStatus(res, 201);
      assert.strictEqual(res.json.data.paymentPlan, undefined);
      assert.strictEqual((await installmentsOf("noplan")).length, 0);
    });

    await test("individual access (no batch): the plan is saved against the enrollment made for them", async () => {
      const res = await register("indiv", {
        batchId: undefined,
        enrollmentType: "INDIVIDUAL",
        paymentPlan: { type: "FULL", deadline: "7_DAYS" },
      });
      expectStatus(res, 201);
      assert.strictEqual(res.json.data.paymentPlan.saved, true);
      const rows = await installmentsOf("indiv");
      assert.strictEqual(rows.length, 1);
      assert.strictEqual(Number(rows[0].amountDue), 25000);
      assert.strictEqual(await userExists("indiv"), true);
    });

    await test("registering with a plan never throws a ReferenceError again (the merged-in old block is gone)", async () => {
      const source = fs.readFileSync(path.join(__dirname, "../src/repositories/student.repository.js"), "utf8");
      assert.ok(!/paymentPlanData/.test(source), "no leftover reference to an undefined variable");
    });

    console.log("\n=== Registration: custom fee and free place (administrators only) ===");

    await test("a custom fee or a free place is refused unless an administrator is registering (the route is public)", async () => {
      for (const [tag, paymentPlan] of Object.entries({
        anoncustom: { type: "CUSTOM", customAmount: 100, deadline: "7_DAYS" },
        anonfree: { type: "FREE" },
      })) {
        expectStatus(await register(tag, { paymentPlan }), 403, tag);
        assert.strictEqual(await userExists(tag), false, `${tag} must not register anyone`);
      }
      // a student's own token is not enough either
      expectStatus(await register("stucustom", { paymentPlan: { type: "CUSTOM", customAmount: 100, deadline: "7_DAYS" } }, a), 403, "student token");
      assert.strictEqual(await userExists("stucustom"), false);
    });

    await test("an administrator can register with a custom fee: one payment of that amount on the chosen deadline", async () => {
      const res = await register("admincustom", { paymentPlan: { type: "CUSTOM", customAmount: 18000, deadline: "14_DAYS", applyScope: "INDIVIDUAL" } }, admin);
      expectStatus(res, 201);
      assert.strictEqual(res.json.data.paymentPlan.saved, true);
      assert.strictEqual(res.json.data.paymentPlan.totalAmount, 18000);
      const rows = await installmentsOf("admincustom");
      assert.strictEqual(rows.length, 1);
      assert.strictEqual(Number(rows[0].amountDue), 18000);
      assert.strictEqual(rows[0].status, "UNPAID");
      assert.strictEqual(rows[0].plan.planName, "Custom Payment");
      assert.strictEqual(Number((await prisma.course.findUnique({ where: { courseId: seed.c1.courseId } })).price), 25000, "course fee untouched");
    });

    await test("a custom fee must be a real positive amount", async () => {
      for (const [tag, customAmount] of Object.entries({ zero: 0, negative: -5, text: "lots", fraction: 10.005, missing: undefined })) {
        expectStatus(await register(`cust${tag}`, { paymentPlan: { type: "CUSTOM", customAmount, deadline: "7_DAYS" } }, admin), 400, tag);
        assert.strictEqual(await userExists(`cust${tag}`), false);
      }
      expectStatus(await register("custnodeadline", { paymentPlan: { type: "CUSTOM", customAmount: 100 } }, admin), 400, "no deadline");
    });

    await test("a free place is settled straight away by a zero-value scholarship payment", async () => {
      const res = await register("adminfree", { paymentPlan: { type: "FREE" } }, admin);
      expectStatus(res, 201);
      const rows = await installmentsOf("adminfree");
      assert.strictEqual(rows.length, 1);
      assert.strictEqual(Number(rows[0].amountDue), 0);
      assert.strictEqual(rows[0].status, "PAID");
      const payment = await prisma.payment.findUnique({ where: { paymentId: rows[0].paymentId } });
      assert.strictEqual(payment.status, "SUCCESS");
      assert.strictEqual(payment.paymentMethod, "SCHOLARSHIP_WAIVER");
      assert.strictEqual(Number(payment.amount), 0);
      assert.strictEqual(rows[0].plan.planName, "Free (Scholarship)");
    });

    await test("'apply to all future individual students' makes the custom amount the course fee (administrators only)", async () => {
      const course = await prisma.course.create({ data: { courseName: `Scope ${RUN}`, price: "9000.00", durationWeeks: 1, status: "ACTIVE" } });
      const before = await register("scopeanon", { courseId: course.courseId, batchId: undefined, enrollmentType: "INDIVIDUAL", paymentPlan: { type: "FULL", deadline: "7_DAYS", applyScope: "COURSE" } });
      expectStatus(before, 201);
      assert.strictEqual(Number((await prisma.course.findUnique({ where: { courseId: course.courseId } })).price), 9000, "a full-price plan never changes the fee");

      const res = await register("scopeadmin", { courseId: course.courseId, batchId: undefined, enrollmentType: "INDIVIDUAL", paymentPlan: { type: "CUSTOM", customAmount: 6500, deadline: "7_DAYS", applyScope: "COURSE" } }, admin);
      expectStatus(res, 201);
      assert.strictEqual(Number((await prisma.course.findUnique({ where: { courseId: course.courseId } })).price), 6500);
    });

    await test("a free course has nothing to bill", async () => {
      const free = await prisma.course.create({ data: { courseName: `Free ${RUN}`, price: "0.00", durationWeeks: 1, status: "ACTIVE" } });
      const freeBatch = await prisma.batch.create({
        data: { courseId: free.courseId, batchName: `Free batch ${RUN}`, capacity: 5, accessStatus: "OPEN", status: "ACTIVE" },
      });
      const res = await register("freecourse", { courseId: free.courseId, batchId: freeBatch.batchId, paymentPlan: { type: "FULL", deadline: "7_DAYS" } });
      expectStatus(res, 201);
      assert.strictEqual(res.json.data.paymentPlan.saved, false);
      assert.strictEqual((await installmentsOf("freecourse")).length, 0);
    });
  } finally {
    console.warn = origWarn;
    console.error = origError;
    await new Promise((r) => server.close(r));
    fs.rmSync(STORAGE_DIR, { recursive: true, force: true });
    await prisma.$disconnect();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error("Test runner crashed:", err);
  process.exit(1);
});
