const express = require("express");
const multer = require("multer");
const router = express.Router();
const { authenticateToken, requireAdmin } = require("../middleware/auth.middleware");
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

// Recording management is for administrators only
router.get("/", authenticateToken, requireAdmin, listRecordings);
router.get("/:id", authenticateToken, requireAdmin, getRecordingById);
router.post("/", authenticateToken, requireAdmin, handleRecordingUpload, createRecording);
router.put("/:id", authenticateToken, requireAdmin, handleRecordingUpload, updateRecording);
router.delete("/:id", authenticateToken, requireAdmin, deleteRecording);

module.exports = router;
