/**
 * IN-MEMORY UNIT TESTS: protected recordings
 * Content keys are sealed at rest (and cannot be read with another secret), and upload
 * pieces must arrive in order with the right size. Fake database; no ffmpeg, no storage.
 *
 * Run: node tests/recording_stream.test.js
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.MEDIA_KEY_SECRET = "media-secret-one";
process.env.RECORDING_TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "citech-rec-"));

const uploads = new Map();
const fakeDb = {
  recordingUpload: {
    async findUnique({ where }) {
      return uploads.get(where.uploadId) || null;
    },
    async update({ where, data }) {
      const u = { ...uploads.get(where.uploadId), ...data };
      uploads.set(where.uploadId, u);
      return u;
    },
  },
};
const dbPath = require.resolve("../src/config/db");
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const stream = require("../src/services/recordingStream.service");

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const lecturer = { userId: 5, role: "INSTRUCTOR" };

test("a content key is sealed and opens back to the same bytes", () => {
  const key = Buffer.from("0123456789abcdef");
  const sealed = stream.sealKey(key);
  assert.ok(!sealed.includes(key.toString("base64")));
  assert.ok(stream.openKey(sealed).equals(key));
});

test("a tampered sealed key is rejected", () => {
  const sealed = stream.sealKey(Buffer.alloc(16, 1)).split(".");
  sealed[2] = Buffer.from("garbage-garbage!").toString("base64url");
  assert.throws(() => stream.openKey(sealed.join(".")));
});

function newUpload(total, chunk) {
  const id = `u${uploads.size + 1}`;
  uploads.set(id, {
    uploadId: id,
    materialId: 1,
    createdBy: 5,
    totalBytes: BigInt(total),
    receivedBytes: 0n,
    chunkSize: chunk,
    nextChunk: 0,
    tempPath: path.join(process.env.RECORDING_TEMP_DIR, `${id}.upload`),
  });
  return id;
}

test("pieces must come in order, be the right size, and a retry is not written twice", async () => {
  const id = newUpload(10, 4);
  await assert.rejects(stream.receiveChunk(lecturer, id, 1, Buffer.alloc(4)), /Piece 0 is expected next/);
  await assert.rejects(stream.receiveChunk(lecturer, id, 0, Buffer.alloc(3)), /should be 4 bytes/);
  await stream.receiveChunk(lecturer, id, 0, Buffer.alloc(4, 1));
  await stream.receiveChunk(lecturer, id, 0, Buffer.alloc(4, 1));
  await stream.receiveChunk(lecturer, id, 1, Buffer.alloc(4, 2));
  const last = await stream.receiveChunk(lecturer, id, 2, Buffer.alloc(2, 3));
  assert.strictEqual(last.received, 10);
  assert.strictEqual(fs.statSync(uploads.get(id).tempPath).size, 10);
});

test("someone else cannot send pieces to an upload", async () => {
  const id = newUpload(4, 4);
  await assert.rejects(stream.receiveChunk({ userId: 9, role: "INSTRUCTOR" }, id, 0, Buffer.alloc(4)), /not found/);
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
  fs.rmSync(process.env.RECORDING_TEMP_DIR, { recursive: true, force: true });
  console.log(`\n${tests.length - failed}/${tests.length} recording stream tests passed`);
  process.exit(failed ? 1 : 0);
})();
