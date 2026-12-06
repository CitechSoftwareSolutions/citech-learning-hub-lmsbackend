const express = require("express");
const multer = require("multer");
const router = express.Router();
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");
const { scopeList, requireTaughtBodyBatches, requireTaughtMaterial } = require("../middleware/lecturerScope.middleware");

const adminOrLecturer = authorizeRoles("ADMIN", "INSTRUCTOR");
const {
  listRecordings,
  getRecordingById,
  createRecording,
  updateRecording,
  deleteRecording,
} = require("../controllers/recordings.controller");

const MAX_RECORDING_SIZE_MB = 250;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_RECORDING_SIZE_MB * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    // Only accept video MIME types or common video extensions
    if (file.mimetype.startsWith("video/") || /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(file.originalname)) {
      cb(null, true);
    } else {
      const err = new Error("Only video files (MP4, WebM, MOV, MKV) are allowed");
      err.statusCode = 400;
      cb(err);
    }
  },
});

function handleRecordingUpload(req, res, next) {
  upload.single("file")(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({
          success: false,
          message: `Video file size exceeds the ${MAX_RECORDING_SIZE_MB}MB limit. Each video must be ${MAX_RECORDING_SIZE_MB}MB or less.`,
        });
      }
      return res.status(400).json({
        success: false,
        message: `Video upload error: ${err.message}`,
      });
    } else if (err) {
      return res.status(err.statusCode || 400).json({
        success: false,
        message: err.message,
      });
    }
    next();
  });
}

// Uploading a video in pieces (any size): start, send pieces in order, finish (or cancel).
// The finished video is converted to encrypted streaming; no plain video file is kept.
const recordingStream = require("../services/recordingStream.service");
const { MEDIA } = require("../config/env");
const wrap = (fn, status = 200) => async (req, res) => {
  try {
    res.status(status).json({ success: true, data: await fn(req) });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : "Upload failed" });
    if (!err.statusCode) console.error("[recordings upload]", err);
  }
};
router.post("/uploads", authenticateToken, adminOrLecturer, requireTaughtBodyBatches({ required: true }),
  wrap((req) => recordingStream.startUpload(req.user, req.body), 201));
router.put("/uploads/:uploadId/chunks/:index", authenticateToken, adminOrLecturer,
  express.raw({ type: "application/octet-stream", limit: `${MEDIA.CHUNK_SIZE_MB + 1}mb` }),
  wrap((req) => recordingStream.receiveChunk(req.user, req.params.uploadId, req.params.index, req.body)));
router.post("/uploads/:uploadId/complete", authenticateToken, adminOrLecturer,
  wrap((req) => recordingStream.completeUpload(req.user, req.params.uploadId)));
router.delete("/uploads/:uploadId", authenticateToken, adminOrLecturer,
  wrap((req) => recordingStream.cancelUpload(req.user, req.params.uploadId)));

// Recording management: admins, and lecturers for the batches they teach
router.get("/", authenticateToken, adminOrLecturer, scopeList(), listRecordings);
router.get("/:id", authenticateToken, adminOrLecturer, requireTaughtMaterial("id"), getRecordingById);
router.post("/", authenticateToken, adminOrLecturer, handleRecordingUpload, requireTaughtBodyBatches({ required: true }), createRecording);
router.put("/:id", authenticateToken, adminOrLecturer, handleRecordingUpload, requireTaughtMaterial("id"), requireTaughtBodyBatches(), updateRecording);
router.delete("/:id", authenticateToken, adminOrLecturer, requireTaughtMaterial("id"), deleteRecording);

module.exports = router;
