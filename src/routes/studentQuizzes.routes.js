const express = require("express");
const router = express.Router();
const {
  listStudentQuizzes,
  startQuizAttempt,
  getQuizAttempt,
  saveQuizAnswer,
  submitQuiz,
  getQuizResults,
} = require("../controllers/studentQuizzes.controller");

router.get("/:studentId/quizzes", listStudentQuizzes);
router.post("/:studentId/quizzes/:quizId/start", startQuizAttempt);
router.get("/:studentId/quizzes/:quizId/attempt", getQuizAttempt);
router.post("/:studentId/quizzes/:quizId/answer", saveQuizAnswer);
router.post("/:studentId/quizzes/:quizId/submit", submitQuiz);
router.get("/:studentId/quizzes/:quizId/results", getQuizResults);

module.exports = router;
