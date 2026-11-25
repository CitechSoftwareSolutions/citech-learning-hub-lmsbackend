const prisma = require("../config/db");
const { createQuestionRecord } = require("../services/questionCreation.service");

/**
 * POST /api/courses/:course_id/question-bank
 * Creates a new question, and its options if question_type === 'mcq'.
 */
async function createQuestion(req, res) {
    const courseId = Number(req.params.course_id);
    const { question_type, question_text, marks, options, created_by, category, module_id } = req.body;
    const questionType = String(question_type || "mcq").toUpperCase();

    try {
        // Fallback created_by to default admin (user_id 1) if not provided
        const creatorId = Number(created_by) || 1;

        const question = await createQuestionRecord(prisma, {
            course_id: courseId,
            module_id,
            category,
            question_type: questionType,
            question_text,
            marks,
            created_by: creatorId,
            explanation: req.body.explanation,
            options,
        });
        return res.status(201).json({
            success: true,
            data: formatQuestion(question),
            message: "Question added successfully",
        });
    } catch (err) {
        console.error("createQuestion error:", err);
        return res.status(500).json({
            success: false,
            data: null,
            message: "Failed to create question",
        });
    }
}

/**
 * GET /api/courses/:course_id/question-bank?search=&category=&module_id=&type=&difficulty=&page=&limit=
 */
async function listQuestions(req, res) {
    const courseId = Number(req.params.course_id);
    const { search, type } = req.query;
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 50;

    const where = {
        courseId,
        status: "ACTIVE",
        ...(search && { questionText: { contains: search, mode: "insensitive" } }),
        ...(type && type !== "all" && { questionType: String(type).toUpperCase() }),
    };

    try {
        const [questions, total] = await Promise.all([
            prisma.questionBank.findMany({
                where,
                include: { options: true },
                skip: (page - 1) * limit,
                take: limit,
                orderBy: { createdAt: "desc" },
            }),
            prisma.questionBank.count({ where }),
        ]);

        return res.json({
            success: true,
            data: questions.map(formatQuestion),
            meta: {
                page,
                limit,
                total,
                total_pages: Math.ceil(total / limit),
            },
        });
    } catch (err) {
        console.error("listQuestions error:", err);
        return res.status(500).json({ success: false, data: null, message: "Failed to fetch questions" });
    }
}

/**
 * DELETE /api/question-bank/:question_id
 */
async function deleteQuestion(req, res) {
    const questionId = Number(req.params.question_id);

    try {
        await prisma.questionBank.update({
            where: { questionId },
            data: { status: "INACTIVE" },
        });

        return res.json({
            success: true,
            message: "Question deleted successfully",
        });
    } catch (err) {
        console.error("deleteQuestion error:", err);
        return res.status(500).json({ success: false, message: "Failed to delete question" });
    }
}

function formatQuestion(q) {
    return {
        question_id: q.questionId,
        id: String(q.questionId),
        title: q.questionText?.substring(0, 60) || "Question #" + q.questionId,
        questionStem: q.questionText,
        type: q.questionType?.toLowerCase(),
        course_id: q.courseId,
        module_id: q.moduleId,
        category: q.category,
        question_type: q.questionType,
        question_text: q.questionText,
        marks: q.marks,
        points: q.marks || 1,
        status: q.status === "ACTIVE" ? "published" : "draft",
        explanation: q.explanation || "",
        created_at: q.createdAt,
        options: q.options?.map((o, idx) => ({
            option_id: o.optionId,
            id: String(o.optionId),
            label: String.fromCharCode(65 + idx),
            option_text: o.optionText,
            text: o.optionText,
            is_correct: o.isCorrect,
            isCorrect: o.isCorrect,
            explanation: o.explanation || "",
        })),
    };
}

module.exports = { createQuestion, listQuestions, deleteQuestion };