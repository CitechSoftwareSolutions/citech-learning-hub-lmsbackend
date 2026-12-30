const express = require("express");
const router = express.Router();
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");
const { scopeList, requireTaughtBodyBatches, requireTaughtMaterial } = require("../middleware/lecturerScope.middleware");

const adminOrLecturer = authorizeRoles("ADMIN", "INSTRUCTOR");
const {
  getVideoDetails,
  listRecordings,
  getRecordingById,
  createRecording,
  updateRecording,
  deleteRecording,
} = require("../controllers/recordings.controller");

// Uploading a video: the browser encrypts it and sends the pieces straight to storage with the links
// given here, then names the upload_token when it saves the recording (POST / or PUT /:id).
const recordingStream = require("../services/recordingStream.service");
const wrap = (fn, status = 200) => async (req, res) => {
  try {
    res.status(status).json({ success: true, data: await fn(req) });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : "Upload failed" });
    if (!err.statusCode) console.error("[recordings upload]", err);
  }
};
router.post("/uploads", authenticateToken, adminOrLecturer, wrap(async (req) => recordingStream.startUpload(req.user, req.body), 201));
router.post("/uploads/links", authenticateToken, adminOrLecturer, wrap((req) => recordingStream.uploadLinks(req.user, req.body)));
router.post("/uploads/cancel", authenticateToken, adminOrLecturer, wrap((req) => recordingStream.cancelUpload(req.user, req.body)));
// The title and picture YouTube publishes for a pasted link (declared before /:id)
router.get("/video-details", authenticateToken, adminOrLecturer, getVideoDetails);

// Recording management: admins, and lecturers for the batches they teach
router.get("/", authenticateToken, adminOrLecturer, scopeList(), listRecordings);
router.get("/:id", authenticateToken, adminOrLecturer, requireTaughtMaterial("id"), getRecordingById);
router.post("/", authenticateToken, adminOrLecturer, requireTaughtBodyBatches({ required: true }), createRecording);
router.put("/:id", authenticateToken, adminOrLecturer, requireTaughtMaterial("id"), requireTaughtBodyBatches(), updateRecording);
router.delete("/:id", authenticateToken, adminOrLecturer, requireTaughtMaterial("id"), deleteRecording);

module.exports = router;
