const prisma = require("../config/db");

/**
 * GET /api/quizzes
 * List quizzes with filtering by batch_id, module_id, status, search, & pagination
 */
async function listQuizzes(req, res) {
  const page = Math.max(Number(req.query.page) || 1, 1);
  const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 100);
  const batchId = req.query.batch_id ? Number(req.query.batch_id) : undefined;
  const moduleId = req.query.module_id ? Number(req.query.module_id) : undefined;
  const statusFilter = req.query.status ? String(req.query.status).toLowerCase() : undefined;
  const search = req.query.search ? String(req.query.search).trim() : undefined;

  const now = new Date();

  const where = {
    ...(batchId ? { batchId } : {}),
    ...(moduleId ? { moduleId } : {}),
    ...(search
      ? {
          OR: [
            { title: { contains: search, mode: "insensitive" } },
            { batch: { batchName: { contains: search, mode: "insensitive" } } },
          ],
        }
      : {}),
  };

  try {
    const exams = await prisma.exam.findMany({
      where,
      include: {
        batch: { select: { batchId: true, batchName: true } },
        module: { select: { moduleId: true, moduleName: true } },
        examQuestions: { select: { questionId: true } },
        _count: { select: { examAttempts: true } },
      },
      orderBy: { examId: "desc" },
    });

    // Format & compute status badge (Draft, Scheduled, Ongoing, Completed)
    const formatted = exams.map((e) => {
      let computedStatus = "DRAFT";
      if (e.status === "COMPLETED") {
        computedStatus = "COMPLETED";
      } else if (e.status === "PUBLISHED") {
        if (e.startAt > now) {
          computedStatus = "SCHEDULED";
        } else if (e.startAt <= now && e.endAt >= now) {
          computedStatus = "ONGOING";
        } else {
          computedStatus = "COMPLETED";
        }
      }

      return {
        quiz_id: e.examId,
        quiz_code: `QZ-2026-${String(e.examId).padStart(3, "0")}`,
        title: e.title,
        batch_id: e.batchId,
        batch_name: e.batch?.batchName || "N/A",
        module_id: e.moduleId,
        module_name: e.module?.moduleName || (e.category === "final" ? "Final Assessment" : "N/A"),
        category: e.category || "modular",
        questions_count: e.examQuestions.length,
        duration_mins: e.durationMins,
        start_at: e.startAt,
        end_at: e.endAt,
        status: computedStatus,
        raw_status: e.status,
        total_marks: e.totalMarks,
        pass_marks: e.passMarks,
        selection_mode: e.selectionMode || "manual",
        attempts_count: e._count.examAttempts,
      };
    });

    // Apply status filter if provided
    let filteredResults = formatted;
    if (statusFilter && statusFilter !== "all") {
      filteredResults = formatted.filter(
        (q) => q.status.toLowerCase() === statusFilter || q.raw_status.toLowerCase() === statusFilter
      );
    }

    const total = filteredResults.length;
    const startIndex = (page - 1) * limit;
    const paginatedResults = filteredResults.slice(startIndex, startIndex + limit);

    return res.json({
      success: true,
      data: {
        quizzes: paginatedResults,
        page,
        limit,
        total,
      },
    });
  } catch (error) {
    console.error("listQuizzes error:", error);
    return res.status(500).json({ success: false, data: null, message: "Failed to fetch quizzes" });
  }
}

/**
 * GET /api/quizzes/:quiz_id
 * Get single quiz by ID with questions
 */
async function getQuizById(req, res) {
  const quizId = Number(req.params.quiz_id);

  try {
    const quiz = await prisma.exam.findUnique({
      where: { examId: quizId },
      include: {
        batch: { select: { batchId: true, batchName: true } },
        module: { select: { moduleId: true, moduleName: true } },
        examQuestions: {
          include: {
            question: {
              include: { options: true },
            },
          },
          orderBy: { questionOrder: "asc" },
        },
        _count: { select: { examAttempts: true } },
      },
    });

    if (!quiz) {
      return res.status(404).json({ success: false, data: null, message: "Quiz not found" });
    }

    const now = new Date();
    let computedStatus = "DRAFT";
    if (quiz.status === "COMPLETED") {
      computedStatus = "COMPLETED";
    } else if (quiz.status === "PUBLISHED") {
      if (quiz.startAt > now) {
        computedStatus = "SCHEDULED";
      } else if (quiz.startAt <= now && quiz.endAt >= now) {
        computedStatus = "ONGOING";
      } else {
        computedStatus = "COMPLETED";
      }
    }

    return res.json({
      success: true,
      data: {
        quiz_id: quiz.examId,
        quiz_code: `QZ-2026-${String(quiz.examId).padStart(3, "0")}`,
        title: quiz.title,
        batch_id: quiz.batchId,
        batch_name: quiz.batch?.batchName || "N/A",
        module_id: quiz.moduleId,
        module_name: quiz.module?.moduleName || "N/A",
        category: quiz.category || "modular",
        duration_mins: quiz.durationMins,
        start_at: quiz.startAt,
        end_at: quiz.endAt,
        total_marks: quiz.totalMarks,
        pass_marks: quiz.passMarks,
        status: computedStatus,
        selection_mode: quiz.selectionMode,
        question_pool: quiz.questionPool,
        random_per_student: quiz.randomPerStudent,
        easy_count: quiz.easyCount,
        medium_count: quiz.mediumCount,
        hard_count: quiz.hardCount,
        reschedule_reason: quiz.rescheduleReason,
        notify_students: quiz.notifyStudents,
        attempts_count: quiz._count.examAttempts,
        questions: quiz.examQuestions.map((eq) => ({
          question_id: eq.question.questionId,
          question_text: eq.question.questionText,
          question_type: eq.question.questionType,
          marks: eq.question.marks,
          module_id: eq.question.moduleId,
          category: eq.question.category,
          options: eq.question.options,
        })),
      },
    });
  } catch (error) {
    console.error("getQuizById error:", error);
    return res.status(500).json({ success: false, data: null, message: "Failed to fetch quiz details" });
  }
}

/**
 * POST /api/quizzes
 * Create new quiz (Manual or Automatic Setup mode)
 */
async function createQuiz(req, res) {
  const {
    title,
    batch_id,
    module_id,
    category,
    duration_mins,
    start_at,
    end_at,
    pass_marks,
    total_marks,
    status,
    selection_mode, // "manual" | "automatic"
    question_ids, // for manual mode
    question_pool, // for automatic mode: "module" | "final" | "all"
    total_questions, // for automatic mode
    easy_count,
    medium_count,
    hard_count,
    random_per_student,
    created_by,
  } = req.body;

  if (!title || !title.trim()) {
    return res.status(422).json({ success: false, message: "Quiz title is required" });
  }
  if (!batch_id) {
    return res.status(422).json({ success: false, message: "Batch selection is required" });
  }
  if (!start_at || !end_at) {
    return res.status(422).json({ success: false, message: "Start date and end date are required" });
  }

  const isAuto = selection_mode === "automatic";
  const creatorId = Number(created_by) || 1;
  const isPublish = status === "PUBLISHED" || status === "PUBLISH";
  const examStatus = isPublish ? "PUBLISHED" : "DRAFT";

  try {
    let selectedQuestions = [];

    if (!isAuto) {
      // Manual Mode: fetch specified question IDs
      if (Array.isArray(question_ids) && question_ids.length > 0) {
        selectedQuestions = await prisma.questionBank.findMany({
          where: { questionId: { in: question_ids.map(Number) }, status: "ACTIVE" },
        });
      }
    } else {
      // Automatic Mode: sample random questions matching pool rules
      const pool = question_pool || "all";
      let poolWhere = { status: "ACTIVE" };

      if (pool === "module" && module_id) {
        poolWhere.moduleId = Number(module_id);
      } else if (pool === "final") {
        poolWhere.category = "final";
      }

      const candidateQuestions = await prisma.questionBank.findMany({
        where: poolWhere,
        include: { options: true },
      });

      // Shuffle candidates
      const shuffled = candidateQuestions.sort(() => 0.5 - Math.random());
      const maxCount = Number(total_questions) || 10;
      selectedQuestions = shuffled.slice(0, maxCount);
    }

    const calculatedTotalMarks = isAuto
      ? (Number(total_questions) || 10) * 1
      : selectedQuestions.reduce((acc, q) => acc + (Number(q.marks) || 1), 0);

    const finalTotalMarks = Number(total_marks) > 0 ? Number(total_marks) : (calculatedTotalMarks || 10);
    const finalPassMarks = Number(pass_marks) > 0 ? Number(pass_marks) : Math.round(finalTotalMarks * 0.5);

    const validExamTypes = ["MOCK", "QUIZ", "MIDTERM", "FINAL"];
    let finalExamType = "QUIZ";
    if (req.body.exam_type && validExamTypes.includes(String(req.body.exam_type).toUpperCase())) {
      finalExamType = String(req.body.exam_type).toUpperCase();
    } else if (title && title.toLowerCase().includes("mock")) {
      finalExamType = "MOCK";
    }

    const examPrice =
      req.body.price !== undefined && req.body.price !== null && req.body.price !== ""
        ? Number(req.body.price)
        : null;
    const currencyCode = req.body.currency_code || "LKR";

    const newQuiz = await prisma.exam.create({
      data: {
        batchId: Number(batch_id),
        moduleId: module_id ? Number(module_id) : null,
        title: title.trim(),
        examType: finalExamType,
        category: category || "modular",
        totalMarks: finalTotalMarks,
        passMarks: finalPassMarks,
        price: examPrice,
        currencyCode: currencyCode,
        durationMins: Number(duration_mins) || 60,
        startAt: new Date(start_at),
        endAt: new Date(end_at),
        createdBy: creatorId,
        status: examStatus,
        selectionMode: isAuto ? "automatic" : "manual",
        questionPool: question_pool || null,
        randomPerStudent: !!random_per_student,
        easyCount: easy_count ? Number(easy_count) : null,
        mediumCount: medium_count ? Number(medium_count) : null,
        hardCount: hard_count ? Number(hard_count) : null,
        examQuestions: {
          create: selectedQuestions.map((q, idx) => ({
            questionId: q.questionId,
            questionOrder: idx + 1,
          })),
        },
      },
      include: {
        batch: { select: { batchName: true } },
        module: { select: { moduleName: true } },
        examQuestions: true,
      },
    });

    return res.status(201).json({
      success: true,
      data: {
        quiz_id: newQuiz.examId,
        title: newQuiz.title,
        status: newQuiz.status,
        questions_count: newQuiz.examQuestions.length,
      },
      message: `Quiz ${examStatus === "PUBLISHED" ? "published" : "saved as draft"} successfully`,
    });
  } catch (error) {
    console.error("createQuiz error:", error);
    return res.status(500).json({ success: false, data: null, message: "Failed to create quiz" });
  }
}

/**
 * PUT /api/quizzes/:quiz_id/reschedule
 * Reschedule quiz start and end time
 */
async function rescheduleQuiz(req, res) {
  const quizId = Number(req.params.quiz_id);
  const { start_at, end_at, reschedule_reason, notify_students } = req.body;

  if (!start_at || !end_at) {
    return res.status(422).json({ success: false, message: "New start time and end time are required" });
  }

  try {
    const updated = await prisma.exam.update({
      where: { examId: quizId },
      data: {
        startAt: new Date(start_at),
        endAt: new Date(end_at),
        rescheduleReason: reschedule_reason || null,
        notifyStudents: !!notify_students,
        status: "PUBLISHED",
      },
    });

    return res.json({
      success: true,
      data: {
        quiz_id: updated.examId,
        start_at: updated.startAt,
        end_at: updated.endAt,
        status: updated.status,
      },
      message: "Quiz rescheduled successfully",
    });
  } catch (error) {
    console.error("rescheduleQuiz error:", error);
    return res.status(500).json({ success: false, message: "Failed to reschedule quiz" });
  }
}

/**
 * DELETE /api/quizzes/:quiz_id
 * Delete quiz and associated records
 */
async function deleteQuiz(req, res) {
  const quizId = Number(req.params.quiz_id);

  try {
    const attemptsCount = await prisma.examAttempt.count({
      where: { examId: quizId },
    });

    await prisma.exam.delete({
      where: { examId: quizId },
    });

    return res.json({
      success: true,
      data: { quiz_id: quizId, affected_student_records: attemptsCount },
      message: "Quiz deleted successfully",
    });
  } catch (error) {
    console.error("deleteQuiz error:", error);
    return res.status(500).json({ success: false, message: "Failed to delete quiz" });
  }
}

module.exports = {
  listQuizzes,
  getQuizById,
  createQuiz,
  rescheduleQuiz,
  deleteQuiz,
};
