const prisma = require("../config/db");

const QUESTION_TYPES = new Set(["mcq", "single_choice", "matching", "true_false", "short_answer", "essay"]);
const CATEGORIES = new Set(["modular", "final"]);
const OPTION_TYPES = new Set(["mcq", "single_choice", "matching", "true_false"]);

async function validateQuestionItem(values, courseId) {
  const questionType = String(values.question_type || values.questionType || "").trim().toLowerCase();
  const category = String(values.category || "").trim().toLowerCase();
  const questionText = String(values.question_text || values.questionText || "").trim();
  const difficultyValue = values.difficulty === null || values.difficulty === undefined
    ? ""
    : String(values.difficulty).trim().toLowerCase();
  const errors = [];
  const warnings = [];
  let moduleId = values.module_id === null || values.module_id === undefined || values.module_id === ""
    ? null
    : Number(values.module_id);

  if (!QUESTION_TYPES.has(questionType)) errors.push(`Question type '${questionType || ""}' is invalid`);
  if (!CATEGORIES.has(category)) errors.push(`Category '${category || ""}' is invalid`);
  if (!questionText) errors.push("Question text is required");

  const marks = values.marks === null || values.marks === undefined || values.marks === ""
    ? null
    : Number(values.marks);
  if (marks === null || !Number.isFinite(marks) || marks <= 0) errors.push("Marks must be a positive number");

  let difficulty = difficultyValue || null;
  if (difficulty && !["easy", "medium", "hard"].includes(difficulty)) {
    errors.push("Difficulty must be easy, medium, or hard");
    difficulty = null;
  }

  const moduleName = values.module_name || values.moduleName || null;
  if (category === "modular") {
    if (moduleId !== null && (!Number.isInteger(moduleId) || moduleId < 1)) moduleId = null;
    if (moduleId !== null) {
      const module = await prisma.module.findFirst({ where: { moduleId, courseId } });
      if (!module) {
        errors.push(`Module '${moduleName || moduleId}' not found in this course`);
        moduleId = null;
      }
    } else if (moduleName) {
      const module = await prisma.module.findFirst({
        where: { courseId, moduleName: { equals: String(moduleName).trim(), mode: "insensitive" } },
      });
      if (module) moduleId = module.moduleId;
      else errors.push(`Module '${String(moduleName).trim()}' not found in this course`);
    } else {
      errors.push("Module is required for modular questions");
    }
  } else {
    moduleId = null;
  }

  const parseOptionBool = (val) => {
    if (typeof val === "boolean") return val;
    if (typeof val === "number") return val === 1;
    const s = String(val || "").trim().toLowerCase();
    return ["true", "yes", "y", "1", "t", "correct"].includes(s);
  };

  const rawOptions = Array.isArray(values.options)
    ? values.options
    : Array.isArray(values.options_json) ? values.options_json : [];
  let options = rawOptions
    .map((option) => ({
      option_text: String(option.option_text || option.optionText || option.text || "").trim(),
      is_correct: parseOptionBool(option.is_correct ?? option.isCorrect),
      explanation: option.explanation !== undefined && option.explanation !== null ? String(option.explanation).trim() : "",
    }))
    .filter((option) => option.option_text);

  if (questionType === "true_false" && options.length === 0) {
    const modelAns = String(values.model_answer || values.modelAnswer || "true").trim().toLowerCase();
    const isTrue = ["true", "t", "yes", "y", "1", "correct"].includes(modelAns);
    options = [
      { option_text: "True", is_correct: isTrue, explanation: isTrue ? String(values.explanation || "").trim() : "" },
      { option_text: "False", is_correct: !isTrue, explanation: !isTrue ? String(values.explanation || "").trim() : "" },
    ];
  }

  if (OPTION_TYPES.has(questionType)) {
    if (options.length < 2) errors.push("At least 2 options are required");
    const correctCount = options.filter((option) => option.is_correct).length;
    if (correctCount === 0) errors.push("At least 1 correct answer is required (set TRUE for correct option)");
    if (questionType === "single_choice" && correctCount > 1) {
      errors.push("Single Choice (Single Best Answer) questions must have exactly 1 correct option");
    }
    if (questionType === "true_false" && correctCount > 1) {
      errors.push("True/False questions must have exactly 1 correct option (True or False)");
    }
  } else {
    if (rawOptions.some((option) => String(option.option_text || option.optionText || option.text || "").trim())) {
      warnings.push("Option columns are ignored for short-answer and essay questions");
    }
  }

  return {
    question_type: questionType,
    category,
    module_id: moduleId,
    module_name: moduleName ? String(moduleName).trim() : null,
    question_text: questionText,
    marks,
    difficulty,
    options,
    model_answer: values.model_answer || values.modelAnswer ? String(values.model_answer || values.modelAnswer).trim() : null,
    explanation: values.explanation ? String(values.explanation).trim() : null,
    validation_errors: errors,
    validation_warnings: warnings,
    is_valid: errors.length === 0,
  };
}

module.exports = { validateQuestionItem, QUESTION_TYPES, CATEGORIES };