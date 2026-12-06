/**
 * IN-MEMORY / TEMP-FOLDER UNIT TESTS
 * Local file storage used when Cloudflare R2 is not configured: upload, signed links,
 * expiry, tampering, path escapes and delete. Uses a temporary folder; no database.
 *
 * Run: node tests/local_storage.test.js
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "citech-files-"));
process.env.FILE_STORAGE_DIR = dir;
process.env.R2_ACCOUNT_ID = "";
process.env.R2_ACCESS_KEY_ID = "";
process.env.R2_SECRET_ACCESS_KEY = "";
process.env.JWT_ACCESS_SECRET = "test-secret";
process.env.API_URL = "http://api.test";

const storage = require("../src/services/storage.service");

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const query = (url) => Object.fromEntries(new URL(url).searchParams);
const keyOf = (url) => new URL(url).pathname.replace("/api/files/", "");

test("R2 counts as not configured without credentials", () => {
  assert.strictEqual(storage.isR2Configured(), false);
});

test("upload saves the file and returns an API link", async () => {
  const { key, fileUrl } = await storage.uploadFile({ buffer: Buffer.from("hello"), originalname: "My Notes!.pdf", mimetype: "application/pdf" });
  assert.match(key, /^materials\/\d+-[0-9a-f]{12}-My_Notes_\.pdf$/);
  assert.strictEqual(fileUrl, `http://api.test/api/files/${key}`);
  assert.strictEqual(fs.readFileSync(path.join(dir, key), "utf8"), "hello");
  assert.strictEqual(storage.extractKeyFromUrl(fileUrl), key);
});

test("a signed link opens the file; tampering, other keys and expiry are refused", async () => {
  const { key } = await storage.uploadFile({ buffer: Buffer.from("x"), originalname: "a.mp4", mimetype: "video/mp4", folder: "recordings" });
  const url = await storage.getSignedDownloadUrl({ key, downloadFileName: "a.mp4", inline: true });
  const q = query(url);
  const ok = storage.verifyLocalLink(keyOf(url), q);
  assert.strictEqual(ok.disposition, "inline");
  assert.throws(() => storage.verifyLocalLink(keyOf(url), { ...q, sig: q.sig.slice(0, -2) + "xx" }), /expired or is not valid/);
  assert.throws(() => storage.verifyLocalLink(keyOf(url), { ...q, d: "attachment" }), /expired or is not valid/);
  assert.throws(() => storage.verifyLocalLink("recordings/other.mp4", q), /expired or is not valid/);
  const old = await storage.getSignedDownloadUrl({ key, expiresIn: 1 });
  const oq = query(old);
  assert.throws(() => storage.verifyLocalLink(key, { ...oq, exp: String(Math.floor(Date.now() / 1000) - 5) }), /expired or is not valid/);
});

test("keys cannot reach outside the storage folder", async () => {
  await assert.rejects(storage.uploadFile({ buffer: Buffer.from("x"), originalname: "a.pdf", mimetype: "x", folder: "../../etc" }), /Invalid file key/);
});

test("delete removes the file and ignores missing ones", async () => {
  const { key } = await storage.uploadFile({ buffer: Buffer.from("x"), originalname: "b.pdf", mimetype: "x" });
  await storage.deleteFile(key);
  assert.strictEqual(fs.existsSync(path.join(dir, key)), false);
  await storage.deleteFile(key);
});

(async () => {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`  ✓ ${t.name}`);
    } catch (err) {
      failed += 1;
      console.error(`  ✗ ${t.name}\n    ${err.stack || err.message}`);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${tests.length - failed}/${tests.length} local storage tests passed`);
  process.exit(failed ? 1 : 0);
})();
