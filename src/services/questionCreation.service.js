async function createQuestionRecord(prisma, data) {
  return prisma.questionBank.create({
    data: {
      courseId: Number(data.course_id),
      moduleId: data.module_id ? Number(data.module_id) : null,
      category: data.category || "modular",
      questionType: String(data.question_type || "mcq").toUpperCase(),
      questionText: data.question_text,
      marks: Number(data.marks) || 1,
      createdBy: Number(data.created_by) || 1,
      status: "ACTIVE",
      explanation: data.explanation ? String(data.explanation).trim() : null,
      options: Array.isArray(data.options) && data.options.length > 0
        ? {
            create: data.options.map((option) => ({
              optionText: option.option_text || option.text,
              isCorrect: !!(option.is_correct ?? option.isCorrect),
              explanation: option.explanation ? String(option.explanation).trim() : null,
            })),
          }
        : undefined,
    },
    include: { options: true },
  });
}

module.exports = { createQuestionRecord };