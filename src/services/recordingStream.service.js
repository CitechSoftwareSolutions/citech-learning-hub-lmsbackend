const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const prisma = require("../config/db");
const { MEDIA, API_URL } = require("../config/env");
const storageService = require("./storage.service");
const paymentAccessService = require("./paymentAccess.service");
const { BadRequestError, NotFoundError, ForbiddenError, AppError } = require("../utils/errors");

/**
 * Protected class recordings.
 *
 * 1. Upload: the browser sends the video in pieces (any size up to RECORDING_MAX_UPLOAD_MB),
 *    which are appended to a temporary file on this server.
 * 2. Processing: ffmpeg turns it into HLS (10-second pieces) encrypted with AES-128 under a
 *    fresh random key per video. The pieces go to storage (R2, or local disk); the original
 *    file is deleted, so no plain video is kept anywhere.
 * 3. Playback: the playlist and the key are only served to a signed-in user allowed to watch,
 *    and only with their token in the Authorization header. The encrypted pieces are fetched
 *    through short-lived signed links. A download tool that grabs the pieces or the playlist
 *    link gets nothing playable: it cannot get the key without the viewer's token.
 *
 * Nothing stops a screen recording; the player's moving watermark discourages sharing one.
 */

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|avi)$/i;
const SEGMENT_SECONDS = 10;
const TEMP_DIR = path.resolve(MEDIA.TEMP_DIR || path.join(__dirname, "../../uploads/tmp/recordings"));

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

async function assertCanManageBatch(user, batchId) {
  if (user.role === "ADMIN") return;
  if (user.role === "INSTRUCTOR" && (await taughtBatchIds(user.userId)).includes(batchId)) return;
  throw new ForbiddenError("You can only manage recordings of batches you teach");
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

// ── Upload in pieces ───────────────────────────────────────────────────────

function cleanText(value, max) {
  const text = value === undefined || value === null ? "" : String(value).trim();
  return text ? text.slice(0, max) : null;
}

/**
 * Start an upload: creates the recording (hidden from students until processed) and an
 * upload record. Returns { uploadId, materialId, chunkSize, totalChunks }.
 */
async function startUpload(user, body = {}) {
  const title = cleanText(body.title, 200);
  if (!title) throw new BadRequestError("Title is required");
  const fileName = cleanText(body.file_name, 255);
  if (!fileName || !VIDEO_EXT.test(fileName)) throw new BadRequestError("Choose a video file (MP4, MOV, WebM, MKV, AVI)");
  const totalBytes = Number(body.file_size);
  const maxBytes = MEDIA.MAX_UPLOAD_MB * 1024 * 1024;
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) throw new BadRequestError("The file size is missing");
  if (totalBytes > maxBytes) throw new BadRequestError(`The video must be ${MEDIA.MAX_UPLOAD_MB} MB or less`);

  const batchId = Number(body.batch_id);
  const moduleId = Number(body.module_id);
  if (!Number.isInteger(batchId) || batchId <= 0) throw new BadRequestError("Batch is required");
  if (!Number.isInteger(moduleId) || moduleId <= 0) throw new BadRequestError("Module is required");
  const [batch, moduleRow] = await Promise.all([
    prisma.batch.findUnique({ where: { batchId } }),
    prisma.module.findUnique({ where: { moduleId } }),
  ]);
  if (!batch) throw new NotFoundError("Batch not found");
  if (!moduleRow) throw new NotFoundError("Module not found");
  if (moduleRow.courseId !== batch.courseId) throw new BadRequestError("The module does not belong to this batch's course");
  await assertCanManageBatch(user, batchId);

  const visibility = String(body.visibility || "VISIBLE").toUpperCase() === "HIDDEN" ? "HIDDEN" : "VISIBLE";
  // Optional: students can watch until this moment
  let deadlineAt = null;
  if (body.deadline_at) {
    deadlineAt = new Date(body.deadline_at);
    if (Number.isNaN(deadlineAt.getTime())) throw new BadRequestError("Access deadline is not a valid date");
  }
  const chunkSize = MEDIA.CHUNK_SIZE_MB * 1024 * 1024;

  await fs.promises.mkdir(TEMP_DIR, { recursive: true });
  const material = await prisma.lectureMaterial.create({
    data: {
      title,
      description: cleanText(body.description, 2000),
      batchId,
      moduleId,
      materialType: "VIDEO",
      fileName,
      fileSizeBytes: totalBytes <= 2147483647 ? totalBytes : null,
      mimeType: cleanText(body.mime_type, 100),
      visibility,
      deadlineAt,
      streamStatus: "UPLOADING",
      uploadedBy: user.userId,
      version: 1,
    },
  });
  const upload = await prisma.recordingUpload.create({
    data: {
      materialId: material.materialId,
      createdBy: user.userId,
      fileName,
      mimeType: cleanText(body.mime_type, 100),
      totalBytes: BigInt(totalBytes),
      chunkSize,
      tempPath: path.join(TEMP_DIR, `${material.materialId}-${crypto.randomBytes(8).toString("hex")}.upload`),
    },
  });
  return {
    uploadId: upload.uploadId,
    materialId: material.materialId,
    chunkSize,
    totalChunks: Math.ceil(totalBytes / chunkSize),
  };
}

async function loadUpload(user, uploadId) {
  const upload = await prisma.recordingUpload.findUnique({ where: { uploadId: String(uploadId) } });
  if (!upload) throw new NotFoundError("Upload not found or already finished");
  if (user.role !== "ADMIN" && upload.createdBy !== user.userId) throw new NotFoundError("Upload not found or already finished");
  return upload;
}

/**
 * Receive piece number `index`. Pieces arrive in order; a piece that was already stored
 * (a retry after a dropped connection) is acknowledged without writing it twice.
 */
async function receiveChunk(user, uploadId, indexParam, buffer) {
  const upload = await loadUpload(user, uploadId);
  const index = Number(indexParam);
  if (!Number.isInteger(index) || index < 0) throw new BadRequestError("Invalid piece number");
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new BadRequestError("The piece is empty");
  if (index < upload.nextChunk) return { received: Number(upload.receivedBytes), nextChunk: upload.nextChunk };
  if (index > upload.nextChunk) throw new AppError(`Piece ${upload.nextChunk} is expected next`, 409);

  const total = Number(upload.totalBytes);
  const isLast = (index + 1) * upload.chunkSize >= total;
  const expected = isLast ? total - index * upload.chunkSize : upload.chunkSize;
  if (buffer.length !== expected) throw new BadRequestError(`Piece ${index} should be ${expected} bytes`);

  await fs.promises.appendFile(upload.tempPath, buffer);
  const updated = await prisma.recordingUpload.update({
    where: { uploadId: upload.uploadId },
    data: { nextChunk: index + 1, receivedBytes: BigInt(Number(upload.receivedBytes) + buffer.length) },
  });
  return { received: Number(updated.receivedBytes), nextChunk: updated.nextChunk };
}

/** All pieces are in: start processing. Returns at once; processing runs in the background. */
async function completeUpload(user, uploadId) {
  const upload = await loadUpload(user, uploadId);
  if (Number(upload.receivedBytes) !== Number(upload.totalBytes)) {
    throw new BadRequestError("The upload is not complete yet");
  }
  await prisma.lectureMaterial.update({ where: { materialId: upload.materialId }, data: { streamStatus: "PROCESSING", streamError: null } });
  enqueue(upload.uploadId);
  return { materialId: upload.materialId, status: "PROCESSING" };
}

/** Stop an upload: removes the unfinished recording and its temporary file */
async function cancelUpload(user, uploadId) {
  const upload = await loadUpload(user, uploadId);
  await fs.promises.rm(upload.tempPath, { force: true });
  await prisma.lectureMaterial.delete({ where: { materialId: upload.materialId } });
  return { cancelled: true };
}

// ── Processing queue (one video at a time) ─────────────────────────────────

const queue = [];
let running = false;

function enqueue(uploadId) {
  if (!queue.includes(uploadId)) queue.push(uploadId);
  if (!running) runQueue();
}

async function runQueue() {
  running = true;
  while (queue.length) {
    const uploadId = queue.shift();
    try {
      await processUpload(uploadId);
    } catch (err) {
      console.error(`[recordings] processing ${uploadId} failed:`, err.message);
    }
  }
  running = false;
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
    child.on("error", (e) => reject(new Error(e.code === "ENOENT" ? `${cmd} is not installed on the server` : e.message)));
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${path.basename(cmd)} failed: ${err.trim().split("\n").pop()}`))));
  });
}

async function probe(file) {
  const out = await run(MEDIA.FFPROBE_PATH, ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name", "-of", "json", file]);
  const data = JSON.parse(out);
  const video = (data.streams || []).find((s) => s.codec_type === "video");
  const audio = (data.streams || []).find((s) => s.codec_type === "audio");
  if (!video) throw new Error("The file has no video track");
  return { duration: Math.round(Number(data.format?.duration) || 0), videoCodec: video.codec_name, audioCodec: audio?.codec_name || null };
}

async function encode(input, workDir, keyInfoPath, copy) {
  const codec = copy
    ? ["-c", "copy"]
    : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-vf", "scale=-2:'min(720,ih)'", "-c:a", "aac", "-b:a", "128k"];
  await run(MEDIA.FFMPEG_PATH, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-i", input,
    "-map", "0:v:0", "-map", "0:a:0?",
    ...codec,
    "-f", "hls",
    "-hls_time", String(SEGMENT_SECONDS),
    "-hls_playlist_type", "vod",
    "-hls_key_info_file", keyInfoPath,
    "-hls_segment_filename", path.join(workDir, "seg_%05d.ts"),
    path.join(workDir, "index.m3u8"),
  ]);
}

async function processUpload(uploadId) {
  const upload = await prisma.recordingUpload.findUnique({ where: { uploadId } });
  if (!upload) return;
  const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "citech-hls-"));
  try {
    const info = await probe(upload.tempPath);
    const key = crypto.randomBytes(16);
    const iv = crypto.randomBytes(16).toString("hex");
    const keyPath = path.join(workDir, "content.key");
    const keyInfoPath = path.join(workDir, "key.info");
    await fs.promises.writeFile(keyPath, key);
    // Line 1 is a placeholder URI: the real key address is put in when the playlist is served
    await fs.promises.writeFile(keyInfoPath, `key\n${keyPath}\n${iv}\n`);

    // Already H.264/AAC (most phone and Zoom recordings): repackage without re-encoding (fast)
    const canCopy = info.videoCodec === "h264" && (!info.audioCodec || info.audioCodec === "aac");
    try {
      await encode(upload.tempPath, workDir, keyInfoPath, canCopy);
    } catch (err) {
      if (!canCopy) throw err;
      await encode(upload.tempPath, workDir, keyInfoPath, false);
    }
    await fs.promises.rm(keyPath, { force: true });

    const streamPath = `streams/${upload.materialId}-${crypto.randomBytes(8).toString("hex")}/`;
    const files = (await fs.promises.readdir(workDir)).filter((f) => f.endsWith(".ts") || f === "index.m3u8");
    for (const f of files) {
      await storageService.putFileAtKey(
        `${streamPath}${f}`,
        path.join(workDir, f),
        f.endsWith(".ts") ? "video/mp2t" : "application/vnd.apple.mpegurl"
      );
    }

    const previous = await prisma.lectureMaterial.findUnique({ where: { materialId: upload.materialId }, select: { streamPath: true } });
    await prisma.lectureMaterial.update({
      where: { materialId: upload.materialId },
      data: {
        streamStatus: "READY",
        streamPath,
        streamKey: sealKey(key),
        streamError: null,
        durationSecs: info.duration || null,
        fileUrl: null,
        vimeoVideoId: null,
        videoLinkUrl: null,
      },
    });
    if (previous?.streamPath && previous.streamPath !== streamPath) await storageService.deletePrefix(previous.streamPath);
    await prisma.recordingUpload.delete({ where: { uploadId } }).catch(() => {});
    await fs.promises.rm(upload.tempPath, { force: true });
  } catch (err) {
    await prisma.lectureMaterial
      .update({ where: { materialId: upload.materialId }, data: { streamStatus: "FAILED", streamError: err.message.slice(0, 500) } })
      .catch(() => {});
    await prisma.recordingUpload.delete({ where: { uploadId } }).catch(() => {});
    await fs.promises.rm(upload.tempPath, { force: true });
    throw err;
  } finally {
    await fs.promises.rm(workDir, { recursive: true, force: true });
  }
}

/** After a restart: carry on with videos that were being processed; fail unfinished ones */
async function resumeInterrupted() {
  try {
    const pending = await prisma.recordingUpload.findMany({ include: { material: { select: { streamStatus: true } } } });
    for (const upload of pending) {
      if (upload.material.streamStatus === "PROCESSING" && fs.existsSync(upload.tempPath)) enqueue(upload.uploadId);
    }
  } catch (err) {
    console.error("[recordings] could not resume processing:", err.message);
  }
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
 * The HLS playlist for one viewer: the key address points back to this API (token needed),
 * and every encrypted piece gets a signed link that lasts long enough to watch the video.
 */
async function playlistFor(user, materialIdParam) {
  const material = await loadReady(materialIdParam);
  await assertCanWatch(user, material);
  const source = await storageService.readText(`${material.streamPath}index.m3u8`);
  const ttl = Math.max(6 * 3600, (material.durationSecs || 0) * 2 + 3600);
  const base = (API_URL || "").replace(/\/$/, "");
  const lines = [];
  for (const line of source.split("\n")) {
    if (line.startsWith("#EXT-X-KEY")) {
      lines.push(line.replace(/URI="[^"]*"/, `URI="${base}/api/stream/${material.materialId}/key"`));
    } else if (line && !line.startsWith("#")) {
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
  receiveChunk,
  completeUpload,
  cancelUpload,
  processUpload,
  resumeInterrupted,
  deleteStream,
  playlistFor,
  keyFor,
  sealKey,
  openKey,
  assertCanWatch,
  TEMP_DIR,
};
