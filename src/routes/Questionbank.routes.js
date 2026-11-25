const express = require("express");
const router = express.Router();

const { createQuestion, listQuestions, deleteQuestion } = require("../controllers/Questionbank.controller");
const { validateCreateQuestion } = require("../repositories/Validatequestion");

router.post("/courses/:course_id/question-bank", validateCreateQuestion, createQuestion);
router.get("/courses/:course_id/question-bank", listQuestions);
router.delete("/question-bank/:question_id", deleteQuestion);

module.exports = router;