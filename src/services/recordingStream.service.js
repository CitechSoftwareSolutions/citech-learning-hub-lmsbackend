const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const prisma = require("../config/db");
const { MEDIA, JWT_ACCESS_SECRET } = require("../config/env");
const storageService = require("./storage.service");
const paymentAccessService = require("./paymentAccess.service");
const { BadRequestError, NotFoundError, ForbiddenError, AppError } = require("../utils/errors");

/**
 * Protected class recordings.
 *
 * 1. Upload: the uploader's browser cuts the video into short streaming pieces (HLS), encrypts each
 *    with AES-128 under a fresh random key made here, and sends them straight to storage with
 *    short-lived links. Nothing passes through this server (Vercel refuses bodies over 4.5 MB and
 *    has no disk or ffmpeg), and no plain video is ever stored.
 * 2. Saving: when the recording is saved, the pieces are checked and the playlist is written.
 * 3. Playback: the playlist and the key are only served to a signed-in user allowed to watch,
 *    and only with their token in the Authorization header. The encrypted pieces are fetched
 *    through short-lived signed links. A download tool that grabs the pieces or the playlist
 *    link gets nothing playable: it cannot get the key without the viewer's token.
 *
 * Nothing stops a screen recording; the player's moving watermark discourages sharing one.
 *
 * (The recording_uploads table belonged to the earlier server-side conversion and is no longer used.)
 */

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv)$/i;
const MB = 1024 * 1024;
/** About 11 hours of 6-second pieces */
const MAX_SEGMENTS = 7000;
const MAX_LINKS_PER_REQUEST = 50;
const LINK_TTL_SECS = 2 * 60 * 60;
const UPLOAD_TTL_SECS = 24 * 60 * 60;

// ── Content key encryption at rest ─────────────────────────────────────────

function keySecret() {
  if (!MEDIA.KEY_SECRET) throw new AppError("MEDIA_KEY_SECRET (or JWT_ACCESS_SECRET) must be set", 500);
  return crypto.createHash("sha256").update(`citech-media:${MEDIA.KEY_SECRET}`).digest();
}

function sealKey(raw) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keySecret(), iv);
  const enc = Buffer.concat([cipher.update(raw), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((b) => b.toString("base64url")).join(".");
}

function openKey(sealed) {
  const [iv, tag, enc] = String(sealed).split(".").map((p) => Buffer.from(p, "base64url"));
  const decipher = crypto.createDecipheriv("aes-256-gcm", keySecret(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]);
}

// ── Who may manage / watch ─────────────────────────────────────────────────

async function taughtBatchIds(userId) {
  const instructor = await prisma.instructor.findUnique({ where: { userId }, select: { instructorId: true } });
  if (!instructor) return [];
  const assignments = await prisma.lecturerAssignment.findMany({
    where: { instructorId: instructor.instructorId },
    select: { batchId: true, courseId: true },
  });
  const direct = assignments.filter((a) => a.batchId).map((a) => a.batchId);
  const courseIds = assignments.filter((a) => !a.batchId).map((a) => a.courseId);
  const viaCourse = courseIds.length
    ? (await prisma.batch.findMany({ where: { courseId: { in: courseIds } }, select: { batchId: true } })).map((b) => b.batchId)
    : [];
  return [...new Set([...direct, ...viaCourse])];
}

/** Whether this signed-in user may watch this recording (same rules as the recordings pages) */
async function assertCanWatch(user, material, now = new Date()) {
  if (user.role === "ADMIN") return;
  if (user.role === "INSTRUCTOR") {
    if ((await taughtBatchIds(user.userId)).includes(material.batchId)) return;
    throw new NotFoundError("Recording not found");
  }
  if (user.role !== "STUDENT") throw new NotFoundError("Recording not found");
  const student = await prisma.student.findFirst({
    where: user.studentId ? { studentId: Number(user.studentId) } : { userId: Number(user.userId) },
    select: { studentId: true },
  });
  const enrolled =
    student &&
    (await prisma.enrollment.count({
      where: { studentId: student.studentId, batchId: material.batchId, accessStatus: "OPEN", status: { in: ["ACTIVE", "COMPLETED"] } },
    })) > 0;
  const visible =
    material.status === "ACTIVE" &&
    material.visibility === "VISIBLE" &&
    (!material.deadlineAt || new Date(material.deadlineAt) > now);
  if (!enrolled || !visible) throw new NotFoundError("Recording not found");
  const accessEval = await paymentAccessService.evaluateStudentAccess(student.studentId);
  if (!paymentAccessService.checkMaterialAccess(material, accessEval).isAccessible) {
    throw new ForbiddenError("This recording is locked because an installment payment is pending.");
  }
}

// ── Upload from the browser ────────────────────────────────────────────────

/** Its own key, so an upload token can never pass as a sign-in token */
const uploadSecret = () => crypto.createHmac("sha256", JWT_ACCESS_SECRET).update("recording-upload").digest("hex");
const segmentName = (index) => `seg_${String(index).padStart(5, "0")}.ts`;

/**
 * Start an upload. The returned token names it from here on; `key` is what the browser encrypts with.
 * No recording exists until one is saved with the token.
 */
function startUpload(user, { file_name: rawName, file_size: rawSize } = {}) {
  const name = String(rawName || "").trim().slice(-255);
  if (!VIDEO_EXT.test(name)) throw new BadRequestError("Choose a video file (MP4, M4V, MOV, WebM or MKV)");
  const size = Number(rawSize);
  if (!Number.isSafeInteger(size) || size <= 0) throw new BadRequestError("The video file is empty");
  if (size > MEDIA.MAX_UPLOAD_MB * MB) throw new BadRequestError(`The video must be ${MEDIA.MAX_UPLOAD_MB} MB or less`);

  const key = crypto.randomBytes(16);
  const upload = { path: `streams/${crypto.randomBytes(16).toString("hex")}/`, sealed: sealKey(key), name, size, userId: user.userId };
  return {
    upload_token: jwt.sign(upload, uploadSecret(), { expiresIn: UPLOAD_TTL_SECS }),
    key: key.toString("base64"),
  };
}

function readUploadToken(token, userId) {
  let upload = null;
  try {
    upload = jwt.verify(String(token), uploadSecret(), { algorithms: ["HS256"] });
  } catch {
    // answered below
  }
  if (!upload || upload.userId !== userId) throw new BadRequestError("This upload has expired. Choose the video file again.");
  return upload;
}

const isSaved = async (upload) => (await prisma.lectureMaterial.count({ where: { streamPath: upload.path } })) > 0;

/** Links to send the next pieces to storage */
async function uploadLinks(user, { upload_token: token, from, count } = {}) {
  const upload = readUploadToken(token, user.userId);
  const first = Number(from);
  const total = Number(count);
  if (!Number.isInteger(first) || first < 0 || !Number.isInteger(total) || total < 1 || total > MAX_LINKS_PER_REQUEST) {
    throw new BadRequestError("Invalid piece numbers");
  }
  if (first + total > MAX_SEGMENTS + MAX_LINKS_PER_REQUEST) throw new BadRequestError("The video is too long");
  if (await isSaved(upload)) throw new BadRequestError("This upload is already saved as a recording");
  return {
    urls: await Promise.all(
      Array.from({ length: total }, (_, i) =>
        storageService.getSignedUploadUrl({ key: `${upload.path}${segmentName(first + i)}`, expiresIn: LINK_TTL_SECS })
      )
    ),
  };
}

/** Give up an upload that was not saved */
async function cancelUpload(user, { upload_token: token } = {}) {
  const upload = readUploadToken(token, user.userId);
  if (!(await isSaved(upload))) await storageService.deletePrefix(upload.path);
  return { cancelled: true };
}

/**
 * Check that every piece arrived and write the playlist. `segments` is the length of each piece in
 * seconds. Returns the recording columns of the finished stream.
 */
async function finishUpload(token, segments, userId) {
  const upload = readUploadToken(token, userId);
  if (!Array.isArray(segments) || segments.length === 0 || segments.length > MAX_SEGMENTS) {
    throw new BadRequestError("The video did not finish uploading. Upload it again.");
  }
  const lengths = segments.map(Number);
  if (lengths.some((n) => !Number.isFinite(n) || n <= 0 || n > 3600)) throw new BadRequestError("The video could not be read. Upload it again.");
  if (await isSaved(upload)) throw new BadRequestError("This upload is already saved as a recording");

  const stored = new Map((await storageService.listPrefix(upload.path)).map((o) => [o.key, o.size]));
  if (lengths.some((_, i) => !(stored.get(`${upload.path}${segmentName(i)}`) > 0))) {
    throw new BadRequestError("The video did not finish uploading. Upload it again.");
  }
  await storageService.putText(
    `${upload.path}index.m3u8`,
    [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...lengths))}`,
      "#EXT-X-MEDIA-SEQUENCE:0",
      "#EXT-X-PLAYLIST-TYPE:VOD",
      // "key" resolves to /api/stream/:id/key next to the playlist. With no IV given, each piece's IV is its number
      '#EXT-X-KEY:METHOD=AES-128,URI="key"',
      ...lengths.flatMap((n, i) => [`#EXTINF:${n.toFixed(6)},`, segmentName(i)]),
      "#EXT-X-ENDLIST",
      "",
    ].join("\n"),
    "application/vnd.apple.mpegurl"
  );
  return {
    streamStatus: "READY",
    streamPath: upload.path,
    streamKey: upload.sealed,
    fileName: upload.name,
    // The column is a 32-bit number
    fileSizeBytes: upload.size <= 2147483647 ? upload.size : null,
    durationSecs: Math.max(1, Math.round(lengths.reduce((a, b) => a + b, 0))),
  };
}

/** Remove a recording's stored stream (when it is deleted or replaced) */
async function deleteStream(material) {
  if (material?.streamPath) await storageService.deletePrefix(material.streamPath);
}

// ── Playback ───────────────────────────────────────────────────────────────

async function loadReady(materialIdParam) {
  const materialId = Number(materialIdParam);
  if (!Number.isInteger(materialId) || materialId <= 0) throw new NotFoundError("Recording not found");
  const material = await prisma.lectureMaterial.findFirst({ where: { materialId, materialType: "VIDEO" } });
  if (!material || material.streamStatus !== "READY" || !material.streamPath) throw new NotFoundError("Recording not found");
  return material;
}

/**
 * The HLS playlist for one viewer: the key address stays relative, so it is this API's (token needed),
 * and every encrypted piece gets a signed link that lasts long enough to watch the video.
 */
async function playlistFor(user, materialIdParam) {
  const material = await loadReady(materialIdParam);
  await assertCanWatch(user, material);
  const source = await storageService.readText(`${material.streamPath}index.m3u8`);
  const ttl = Math.max(6 * 3600, (material.durationSecs || 0) * 2 + 3600);
  const lines = [];
  for (const line of source.split("\n")) {
    if (line && !line.startsWith("#")) {
      lines.push(await storageService.getSignedDownloadUrl({ key: `${material.streamPath}${line.trim()}`, inline: true, expiresIn: ttl }));
    } else {
      lines.push(line);
    }
  }
  return lines.join("\n");
}

/** The 16-byte content key, for a viewer allowed to watch */
async function keyFor(user, materialIdParam) {
  const material = await loadReady(materialIdParam);
  await assertCanWatch(user, material);
  return openKey(material.streamKey);
}

module.exports = {
  startUpload,
  uploadLinks,
  finishUpload,
  cancelUpload,
  deleteStream,
  playlistFor,
  keyFor,
  sealKey,
  openKey,
  assertCanWatch,
};
