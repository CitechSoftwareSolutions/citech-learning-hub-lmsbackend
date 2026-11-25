const express = require("express");
const examController = require("../controllers/exam.controller");
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");

const router = express.Router();

// PATCH /api/exams/:examId - Update an exam
router.patch(
  "/:examId",
  authenticateToken,
  authorizeRoles("ADMIN"),
  examController.updateExam
);

// DELETE /api/exams/:examId - Delete an exam
router.delete(
  "/:examId",
  authenticateToken,
  authorizeRoles("ADMIN"),
  examController.deleteExam
);

module.exports = router;
