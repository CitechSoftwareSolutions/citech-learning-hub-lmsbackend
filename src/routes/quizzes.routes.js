const express = require("express");
const router = express.Router();
const {
  listQuizzes,
  getQuizById,
  createQuiz,
  rescheduleQuiz,
  deleteQuiz,
} = require("../controllers/quizzes.controller");

router.get("/", listQuizzes);
router.get("/:quiz_id", getQuizById);
router.post("/", createQuiz);
router.put("/:quiz_id/reschedule", rescheduleQuiz);
router.delete("/:quiz_id", deleteQuiz);

module.exports = router;
