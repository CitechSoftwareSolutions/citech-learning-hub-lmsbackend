const express = require("express");
const router = express.Router();
const { authenticateToken } = require("../middleware/auth.middleware");
const {
  getStudentRecordings,
  getStudentRecordingById,
  saveStudentRecordingProgress,
} = require("../controllers/studentRecordings.controller");

router.get("/recordings", authenticateToken, getStudentRecordings);
router.get("/recordings/:id", authenticateToken, getStudentRecordingById);
router.post("/recordings/:id/progress", authenticateToken, saveStudentRecordingProgress);

module.exports = router;
