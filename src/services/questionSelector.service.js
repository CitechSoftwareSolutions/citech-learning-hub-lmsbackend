const prisma = require("../config/db");

/**
 * Shuffle an array in-place using Fisher-Yates algorithm
 */
function shuffleArray(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * selectRandomQuestions
 *
 * @param {Object} params
 * @param {number} params.courseId
 * @param {number|null} [params.moduleId]
 * @param {string} params.category - 'modular' | 'final'
 * @param {string[]} params.questionTypes - e.g. ['single_choice', 'true_false'] or all modular types
 * @param {number} params.count - Number of questions requested
 * @returns {Promise<Array>} Array of QuestionBank items with options
 */
async function selectRandomQuestions({ courseId, moduleId, category, questionTypes, count }) {
  const normalizedCourseId = Number(courseId);
  const normalizedCount = Number(count);

  if (!normalizedCourseId || normalizedCourseId < 1) {
    throw new Error("A valid course_id is required");
  }

  if (!normalizedCount || normalizedCount < 1) {
    throw new Error("Question count must be a positive integer");
  }

  // Normalize question types to uppercase to match Prisma enum
  const typesUpper = (Array.isArray(questionTypes) ? questionTypes : ["SINGLE_CHOICE", "TRUE_FALSE"]).map((t) =>
    String(t).toUpperCase()
  );

  const where = {
    courseId: normalizedCourseId,
    status: "ACTIVE",
    questionType: { in: typesUpper },
  };

  if (category === "final") {
    where.category = "final";
  } else {
    where.category = "modular";
    if (moduleId !== undefined && moduleId !== null && moduleId !== "" && moduleId !== "null") {
      where.moduleId = Number(moduleId);
    }
  }

  // Fetch all matching questions from database
  const eligibleQuestions = await prisma.questionBank.findMany({
    where,
    include: {
      options: {
        select: {
          optionId: true,
          questionId: true,
          optionText: true,
          isCorrect: true,
        },
      },
    },
  });

  if (eligibleQuestions.length < normalizedCount) {
    const error = new Error(
      `Insufficient questions available in question bank. Requested ${normalizedCount}, but only found ${eligibleQuestions.length} eligible questions.`
    );
    error.code = "INSUFFICIENT_QUESTIONS";
    error.available = eligibleQuestions.length;
    error.requested = normalizedCount;
    throw error;
  }

  // Shuffle questions randomly
  const shuffled = shuffleArray(eligibleQuestions);

  // Take the required count
  return shuffled.slice(0, normalizedCount);
}

module.exports = {
  selectRandomQuestions,
  shuffleArray,
};
