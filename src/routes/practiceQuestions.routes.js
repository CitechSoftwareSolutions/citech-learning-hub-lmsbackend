const express = require("express");
const { getPracticeQuestions, checkPracticeQuestion } = require("../controllers/practiceQuestions.controller");
const { validatePracticeCheck } = require("../middleware/validatePracticeCheck");

const router = express.Router();

router.get("/students/:student_id/practice-questions", getPracticeQuestions);
router.post("/practice-questions/:question_id/check", validatePracticeCheck, checkPracticeQuestion);

module.exports = router;