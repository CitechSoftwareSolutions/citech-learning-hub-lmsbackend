const prisma = require("../config/db");

/**
 * Reviewing a submitted mock exam / practice paper: every question with the
 * student's answer, the correct answer, and the explanations.
 *
 * Only the student the attempt belongs to (and admins) may see it, and only once
 * the attempt has been submitted: before that it would give the answers away.
 */

class ReviewError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

const REVIEW_QUESTION_INCLUDE = {
  question: {
    include: {
      options: {
        orderBy: { optionId: "asc" },
        select: { optionId: true, optionText: true, isCorrect: true, explanation: true },
      },
    },
  },
};

/**
 * Remember which questions a mock exam was made of, in the order they were shown,
 * so the review can list questions the student skipped too.
 * @param {number} mockExamId
 * @param {Array<{questionId: number}>} questions in display order
 * @param {object} [db] the Prisma client (replaceable in tests)
 */
async function saveAttemptQuestions(mockExamId, questions, db = prisma) {
  if (!questions || questions.length === 0) return 0;
  const result = await db.studentMockExamQuestion.createMany({
    data: questions.map((q, index) => ({ mockExamId, questionId: q.questionId, questionOrder: index + 1 })),
    skipDuplicates: true,
  });
  return result.count;
}

/** The student record id of the signed-in user, or null for someone with no student profile */
async function studentIdOf(user, db = prisma) {
  if (!user) return null;
  if (user.studentId) return Number(user.studentId);
  if (!user.userId) return null;
  const student = await db.student.findUnique({ where: { userId: user.userId }, select: { studentId: true } });
  return student ? student.studentId : null;
}

/** Admins see anyone's; a student only their own */
async function assertCanView(user, ownerStudentId, db = prisma) {
  if (!user) throw new ReviewError(401, "Authentication required");
  const role = String(user.role || "").toUpperCase();
  if (role === "ADMIN") return;
  if (role === "STUDENT" && (await studentIdOf(user, db)) === ownerStudentId) return;
  throw new ReviewError(403, "Access denied: you can only view your own attempts");
}

function questionStatus(answer) {
  const answered = answer && (answer.selectedOptionId !== null && answer.selectedOptionId !== undefined
    ? true
    : Boolean(answer.answerText && String(answer.answerText).trim()));
  if (!answered) return "unanswered";
  return answer.isCorrect ? "correct" : "incorrect";
}

function formatQuestion(question, answer, order) {
  const selectedId = answer?.selectedOptionId ?? null;
  return {
    question_id: question.questionId,
    question_order: order,
    question_text: question.questionText,
    question_type: String(question.questionType || "").toLowerCase(),
    marks: Number(question.marks) || 0,
    /** The overall explanation of the question */
    explanation: question.explanation || null,
    status: questionStatus(answer),
    selected_option_id: selectedId,
    answer_text: answer?.answerText || null,
    options: (question.options || []).map((option) => ({
      option_id: option.optionId,
      option_text: option.optionText,
      is_correct: Boolean(option.isCorrect),
      is_selected: selectedId !== null && option.optionId === selectedId,
      /** Why this option is right or wrong */
      explanation: option.explanation || null,
    })),
  };
}

/**
 * Build the review of a submitted attempt. Pure: takes the attempt as loaded by
 * getReview (with its exam's questions and the student's answers).
 * Attempts made before questions were stored list only the questions that were answered.
 */
function buildReview(attempt) {
  const answersByQuestion = new Map((attempt.answers || []).map((a) => [a.questionId, a]));
  const stored = [...(attempt.mockExam?.questions || [])].sort((a, b) => a.questionOrder - b.questionOrder);

  let questions;
  let complete = true;
  if (stored.length > 0) {
    questions = stored.map((row, i) => formatQuestion(row.question, answersByQuestion.get(row.questionId), row.questionOrder || i + 1));
  } else {
    complete = false;
    questions = [...(attempt.answers || [])]
      .sort((a, b) => a.id - b.id)
      .filter((a) => a.question)
      .map((a, i) => formatQuestion(a.question, a, i + 1));
  }

  const summary = { total: questions.length, correct: 0, incorrect: 0, unanswered: 0 };
  for (const q of questions) summary[q.status] += 1;

  return {
    attempt_id: attempt.id,
    attempt_number: attempt.attemptNumber,
    status: attempt.status,
    exam_source: attempt.mockExam?.examSource ?? null,
    course_name: attempt.mockExam?.course?.courseName ?? null,
    module_name: attempt.mockExam?.module?.moduleName ?? null,
    submitted_at: attempt.submittedAt,
    score: attempt.score,
    total_marks: attempt.totalMarks,
    percentage: attempt.percentage,
    /** False for older attempts, whose skipped questions were never recorded */
    includes_unanswered: complete,
    summary,
    questions,
  };
}

/**
 * The review of one attempt for the signed-in user.
 * @param {number} attemptId
 * @param {{userId?: number, role?: string, studentId?: number}} user
 */
async function getReview(attemptId, user, db = prisma) {
  if (!Number.isInteger(attemptId) || attemptId < 1) throw new ReviewError(422, "A valid attempt_id is required");

  const attempt = await db.studentMockExamAttempt.findUnique({
    where: { id: attemptId },
    include: {
      mockExam: {
        include: {
          course: { select: { courseName: true } },
          module: { select: { moduleName: true } },
          questions: { orderBy: { questionOrder: "asc" }, include: REVIEW_QUESTION_INCLUDE },
        },
      },
      answers: { include: REVIEW_QUESTION_INCLUDE },
    },
  });
  if (!attempt) throw new ReviewError(404, "Mock exam attempt not found");

  await assertCanView(user, attempt.mockExam.studentId, db);

  if (attempt.status !== "submitted") {
    throw new ReviewError(409, "The review is available once you have submitted this attempt");
  }
  return buildReview(attempt);
}

/**
 * A student's submitted attempts, newest first, for a "review your attempts" list.
 * @param {number} studentId
 */
async function listAttempts(studentId, user, { limit = 20 } = {}, db = prisma) {
  if (!Number.isInteger(studentId) || studentId < 1) throw new ReviewError(422, "A valid student_id is required");
  await assertCanView(user, studentId, db);

  const take = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const attempts = await db.studentMockExamAttempt.findMany({
    where: { status: "submitted", mockExam: { studentId } },
    orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
    take,
    include: {
      mockExam: {
        include: {
          course: { select: { courseName: true } },
          module: { select: { moduleName: true } },
        },
      },
    },
  });

  return attempts.map((a) => ({
    attempt_id: a.id,
    attempt_number: a.attemptNumber,
    exam_source: a.mockExam.examSource,
    course_name: a.mockExam.course?.courseName ?? null,
    module_name: a.mockExam.module?.moduleName ?? null,
    total_questions: a.mockExam.totalQuestions,
    submitted_at: a.submittedAt,
    score: a.score,
    total_marks: a.totalMarks,
    percentage: a.percentage,
  }));
}

module.exports = {
  ReviewError,
  saveAttemptQuestions,
  buildReview,
  getReview,
  listAttempts,
  assertCanView,
};
