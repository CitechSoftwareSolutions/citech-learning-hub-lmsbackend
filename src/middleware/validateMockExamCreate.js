function validateMockExamCreate(req, res, next) {
  const errors = [];
  const { course_id, exam_source, module_id, total_questions, duration_mins } = req.body;
  const studentId = Number(req.params.student_id);

  if (!Number.isInteger(studentId) || studentId < 1) {
    errors.push({ field: "student_id", message: "A valid student_id is required in route parameter" });
  }

  const courseId = Number(course_id);
  if (!Number.isInteger(courseId) || courseId < 1) {
    errors.push({ field: "course_id", message: "A valid course_id is required" });
  }

  const allowedSources = ["lesson", "mixed_mock", "final_mock"];
  if (!exam_source || !allowedSources.includes(exam_source)) {
    errors.push({
      field: "exam_source",
      message: "exam_source must be one of: 'lesson', 'mixed_mock', 'final_mock'",
    });
  }

  if (exam_source === "lesson") {
    const moduleId = Number(module_id);
    if (!Number.isInteger(moduleId) || moduleId < 1) {
      errors.push({ field: "module_id", message: "module_id is required and must be a valid ID when exam_source is 'lesson'" });
    }
  }

  const totalQuestions = Number(total_questions);
  if (!Number.isInteger(totalQuestions) || totalQuestions < 1) {
    errors.push({ field: "total_questions", message: "total_questions must be a positive integer" });
  }

  if (duration_mins !== undefined) {
    const duration = Number(duration_mins);
    if (!Number.isInteger(duration) || duration < 1) {
      errors.push({ field: "duration_mins", message: "duration_mins must be a positive integer" });
    }
  }

  if (errors.length > 0) {
    return res.status(422).json({
      success: false,
      data: null,
      message: "Validation failed",
      errors,
    });
  }

  next();
}

module.exports = { validateMockExamCreate };
