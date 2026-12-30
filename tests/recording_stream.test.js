/**
 * UNIT TESTS: protected recordings
 * Content keys are sealed at rest; an uploaded video is accepted only when every encrypted piece has
 * arrived; its playlist gives nothing away. Fake database, temporary folder for storage.
 *
 * Run: node tests/recording_stream.test.js
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "citech-rec-"));
process.env.FILE_STORAGE_DIR = dir;
process.env.R2_ACCOUNT_ID = "";
process.env.R2_ACCESS_KEY_ID = "";
process.env.R2_SECRET_ACCESS_KEY = "";
process.env.JWT_ACCESS_SECRET = "test-secret";
process.env.MEDIA_KEY_SECRET = "media-secret-one";
process.env.API_URL = "http://api.test";

const saved = [];
const fakeDb = {
  lectureMaterial: {
    count: async ({ where }) => saved.filter((m) => m.streamPath === where.streamPath).length,
    findFirst: async ({ where }) => saved.find((m) => m.materialId === where.materialId) || null,
  },
};
const dbPath = require.resolve("../src/config/db");
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const stream = require("../src/services/recordingStream.service");
const storage = require("../src/services/storage.service");
const { sourceOf, readVideo } = require("../src/services/recordingVideo.service");

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const lecturer = { userId: 5, role: "INSTRUCTOR" };
const file = { file_name: "week 3.mp4", file_size: 5000 };

/** What the browser does with a link: PUT the bytes to it */
async function put(url, bytes) {
  const u = new URL(url);
  await storage.saveLocalUpload(u.pathname.replace("/api/files/", ""), Object.fromEntries(u.searchParams), Buffer.from(bytes));
}

test("a content key is sealed and opens back to the same bytes; a tampered one is rejected", () => {
  const key = Buffer.from("0123456789abcdef");
  const sealed = stream.sealKey(key);
  assert.ok(!sealed.includes(key.toString("base64")));
  assert.ok(stream.openKey(sealed).equals(key));
  const parts = sealed.split(".");
  parts[2] = Buffer.from("garbage-garbage!").toString("base64url");
  assert.throws(() => stream.openKey(parts.join(".")));
});

test("only video files of a sensible size can be started", () => {
  assert.throws(() => stream.startUpload(lecturer, { ...file, file_name: "notes.pdf" }), /Choose a video file/);
  assert.throws(() => stream.startUpload(lecturer, { ...file, file_size: 0 }), /empty/);
  assert.throws(() => stream.startUpload(lecturer, { ...file, file_size: 1e12 }), /MB or less/);
});

test("an upload is saved only once every piece has arrived, and then only once", async () => {
  const { upload_token, key } = stream.startUpload(lecturer, file);
  const { urls } = await stream.uploadLinks(lecturer, { upload_token, from: 0, count: 2 });
  await put(urls[0], "piece-0");
  await assert.rejects(stream.finishUpload(upload_token, [6, 3.5], 5), /did not finish uploading/);
  await put(urls[1], "piece-1");
  await assert.rejects(stream.finishUpload(upload_token, [], 5), /did not finish uploading/);
  await assert.rejects(stream.finishUpload(upload_token, [6, "x"], 5), /could not be read/);
  await assert.rejects(stream.finishUpload(upload_token, [6, 3.5], 9), /expired/, "someone else's upload");

  const columns = await stream.finishUpload(upload_token, [6, 3.5], 5);
  assert.strictEqual(columns.streamStatus, "READY");
  assert.strictEqual(columns.durationSecs, 10);
  assert.ok(stream.openKey(columns.streamKey).equals(Buffer.from(key, "base64")));

  saved.push({ materialId: 1, ...columns });
  await assert.rejects(stream.finishUpload(upload_token, [6, 3.5], 5), /already saved/);
  await assert.rejects(stream.uploadLinks(lecturer, { upload_token, from: 0, count: 1 }), /already saved/);
  await stream.cancelUpload(lecturer, { upload_token });
  assert.strictEqual((await storage.listPrefix(columns.streamPath)).length, 3, "cancelling never deletes a saved video");

  const playlist = await stream.playlistFor({ role: "ADMIN" }, 1);
  assert.match(playlist, /#EXT-X-KEY:METHOD=AES-128,URI="key"/);
  assert.strictEqual(playlist.match(/^http:\/\/api\.test\/api\/files\/streams\/.*sig=/gm).length, 2);
  assert.ok(!playlist.includes(key), "the key is never in the playlist");
});

test("giving up an upload removes its pieces", async () => {
  const { upload_token } = stream.startUpload(lecturer, file);
  const { urls } = await stream.uploadLinks(lecturer, { upload_token, from: 0, count: 1 });
  await put(urls[0], "piece");
  const folder = new URL(urls[0]).pathname.replace("/api/files/", "").replace(/[^/]+$/, "");
  assert.strictEqual((await storage.listPrefix(folder)).length, 1);
  await stream.cancelUpload(lecturer, { upload_token });
  assert.strictEqual((await storage.listPrefix(folder)).length, 0);
});

test("a changed upload link, or a viewing link used to upload, is refused", async () => {
  const { upload_token } = stream.startUpload(lecturer, file);
  const { urls } = await stream.uploadLinks(lecturer, { upload_token, from: 0, count: 1 });
  await assert.rejects(put(urls[0].replace("seg_00000", "seg_00001"), "x"), /not valid/);
  const view = await storage.getSignedDownloadUrl({ key: "streams/a/seg_00000.ts", inline: true });
  await assert.rejects(put(view, "x"), /not valid/);
  await assert.rejects(stream.uploadLinks(lecturer, { upload_token, from: 0, count: 5000 }), /Invalid piece/);
});

test("each kind of link is recognised; live-class and non-video links are refused", async () => {
  const read = (link) => readVideo({ video_link_url: link }, 5);
  const kinds = {
    "https://youtu.be/dQw4w9WgXcQ?si=abc": "YOUTUBE",
    "https://www.youtube.com/live/dQw4w9WgXcQ": "YOUTUBE",
    "https://vimeo.com/123456789?share=copy": "VIMEO",
    "https://us02web.zoom.us/rec/share/abc.def?pwd=x": "ZOOM",
    "https://example.com/video/1": "LINK",
  };
  for (const [link, kind] of Object.entries(kinds)) assert.strictEqual(sourceOf(await read(link)), kind, link);
  assert.strictEqual((await read("https://youtu.be/dQw4w9WgXcQ?si=abc")).videoLinkUrl, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await assert.rejects(read("https://us02web.zoom.us/j/123456789?pwd=x"), /joins a live class/);
  await assert.rejects(read("https://www.youtube.com/@channel"), /does not open a video/);
  await assert.rejects(read("https://vimeo.com/user/about"), /not a valid Vimeo/);
  await assert.rejects(read("http://example.com/v"), /https/);
  await assert.rejects(read("javascript:alert(1)"), /https/);
  await assert.rejects(readVideo({ video_link_url: "https://youtu.be/dQw4w9WgXcQ", vimeo_video_id: "123456789" }, 5), /one video/);
  assert.strictEqual(await readVideo({ title: "x" }, 5), null);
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
  console.log(`\n${tests.length - failed}/${tests.length} recording stream tests passed`);
  process.exit(failed ? 1 : 0);
})();
