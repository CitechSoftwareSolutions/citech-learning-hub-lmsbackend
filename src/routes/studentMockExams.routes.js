const express = require("express");
const router = express.Router();
const {
  createMockExam,
  submitMockExamAttempt,
  getMockExamAttempt,
  getMockExamAttemptReview,
  listStudentAttempts,
  getFinalMockStatus,
  resetFinalMockAccess,
  setFinalExamCutoff,
  getFinalExamCutoff,
} = require("../controllers/studentMockExams.controller");
const { validateMockExamCreate } = require("../middleware/validateMockExamCreate");
const { authenticateToken } = require("../middleware/auth.middleware");

// Student mock exams creation and status
router.post("/students/:student_id/mock-exams", validateMockExamCreate, createMockExam);
router.get("/students/:student_id/final-mock-status", getFinalMockStatus);

// Mock exam attempts submission and review
router.post("/mock-exams/attempts/:attempt_id/submit", submitMockExamAttempt);
router.get("/mock-exams/attempts/:attempt_id", authenticateToken, getMockExamAttempt);

// Review of a submitted attempt: each question with the answer, the correct answer
// and the explanations. Signed-in owner (or an admin) only.
router.get("/mock-exams/attempts/:attempt_id/review", authenticateToken, getMockExamAttemptReview);

// A student's submitted attempts, newest first (for the "review your attempts" list)
router.get("/students/:student_id/mock-exam-attempts", authenticateToken, listStudentAttempts);

// Admin controls: Reset attempts & Cutoff configuration
router.put("/admin/students/:student_id/final-mock-access/reset", resetFinalMockAccess);
router.post("/admin/courses/:course_id/final-exam-cutoff", setFinalExamCutoff);
router.get("/admin/courses/:course_id/final-exam-cutoff", getFinalExamCutoff);

module.exports = router;
