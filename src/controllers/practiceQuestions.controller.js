const prisma = require("../config/db");

const activeStatus = "ACTIVE";
const answerTypes = new Set(["MCQ", "SINGLE_CHOICE", "MATCHING", "TRUE_FALSE"]);

async function getPracticeQuestions(req, res) {
    const studentId = Number(req.params.student_id);
    const courseId = Number(req.query.course_id);
    const moduleId = req.query.module_id === undefined || req.query.module_id === "null" || req.query.module_id === null
        ? null
        : Number(req.query.module_id);
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);

    if (!Number.isInteger(studentId) || studentId < 1 || !Number.isInteger(courseId) || courseId < 1 ||
        (moduleId !== null && (!Number.isInteger(moduleId) || moduleId < 1))) {
        return res.status(422).json({
            success: false,
            data: null,
            message: "course_id and valid route identifiers are required",
        });
    }

    // Final Review (moduleId === null) returns all questions for the course
    const where = {
        courseId,
        status: activeStatus,
        ...(moduleId !== null ? { moduleId } : {}),
    };

    try {
        const [questions, total, reviewed] = await Promise.all([
            prisma.questionBank.findMany({
                where,
                include: {
                    options: { select: { optionId: true, optionText: true, isCorrect: true, explanation: true } },
                    practiceProgress: {
                        where: { studentId },
                        select: { isReviewed: true, selectedOptionId: true, answerText: true, isCorrect: true },
                    },
                },
                skip: (page - 1) * limit,
                take: limit,
                orderBy: { questionId: "asc" },
            }),
            prisma.questionBank.count({ where }),
            prisma.studentPracticeProgress.count({
                where: {
                    studentId,
                    isReviewed: true,
                    question: where,
                },
            }),
        ]);

        return res.json({
            success: true,
            data: {
                questions: questions.map((question) => {
                    const progress = question.practiceProgress[0];
                    const qTypeUpper = (question.questionType || "").toUpperCase();

                    let mappedOptions = Array.isArray(question.options)
                        ? question.options.map((option) => ({
                            option_id: option.optionId,
                            option_text: option.optionText,
                            is_correct: progress?.isReviewed ? option.isCorrect : undefined,
                            explanation: progress?.isReviewed ? (option.explanation || null) : null,
                        }))
                        : [];

                    if (qTypeUpper === "TRUE_FALSE" && mappedOptions.length === 0) {
                        mappedOptions = [
                            { option_id: 100001, option_text: "True", is_correct: progress?.isReviewed ? true : undefined, explanation: progress?.isReviewed ? "This statement is correct. See the explanation for details." : null },
                            { option_id: 100002, option_text: "False", is_correct: progress?.isReviewed ? false : undefined, explanation: progress?.isReviewed ? "This statement is not correct. See the explanation for details." : null },
                        ];
                    }

                    const correctOption = question.options.find((option) => option.isCorrect);
                    let correctOptionId = correctOption?.optionId || null;
                    if (qTypeUpper === "TRUE_FALSE" && !correctOptionId) {
                        correctOptionId = 100001;
                    }

                    const selectedOpt = progress?.selectedOptionId
                        ? question.options.find((option) => option.optionId === progress.selectedOptionId)
                        : null;

                    const fallbackExplanation = correctOption
                        ? (correctOption.explanation || `Expected answer / key learning point: ${correctOption.optionText}`)
                        : qTypeUpper === "TRUE_FALSE"
                        ? "Expected answer / key learning point: True"
                        : "Question reviewed successfully.";

                    const explanationText = question.explanation || fallbackExplanation;

                    return {
                        question_id: question.questionId,
                        question_text: question.questionText,
                        question_type: question.questionType.toLowerCase(),
                        options: mappedOptions,
                        is_reviewed: progress?.isReviewed || false,
                        selected_option_id: progress?.selectedOptionId || null,
                        selected_option_explanation: progress?.isReviewed ? (selectedOpt?.explanation || null) : null,
                        user_answer_text: progress?.answerText || null,
                        is_correct: progress?.isCorrect ?? null,
                        correct_option_id: progress?.isReviewed ? correctOptionId : null,
                        explanation: progress?.isReviewed ? explanationText : null,
                    };
                }),
                module_progress: { reviewed, total },
                page,
                limit,
                total,
            },
        });
    } catch (error) {
        console.error("getPracticeQuestions error:", error);
        return res.status(500).json({ success: false, data: null, message: "Failed to fetch practice questions" });
    }
}

async function checkPracticeQuestion(req, res) {
    const questionId = Number(req.params.question_id);
    const studentId = Number(req.body.student_id);
    const selectedOptionId = req.body.selected_option_id === undefined || req.body.selected_option_id === null
        ? null
        : Number(req.body.selected_option_id);
    const answerText = req.body.answer_text || req.body.user_answer_text || null;

    try {
        const [question, student] = await Promise.all([
            prisma.questionBank.findUnique({
                where: { questionId },
                include: { options: { select: { optionId: true, optionText: true, isCorrect: true, explanation: true } } },
            }),
            prisma.student.findUnique({ where: { studentId } }),
        ]);

        if (!question || question.status !== activeStatus) {
            return res.status(404).json({ success: false, data: null, message: "Active question not found" });
        }
        if (!student) {
            return res.status(404).json({ success: false, data: null, message: "Student not found" });
        }

        const qTypeUpper = question.questionType.toUpperCase();

        if (answerTypes.has(qTypeUpper) && selectedOptionId === null) {
            return res.status(422).json({
                success: false,
                data: null,
                message: "selected_option_id is required for choice questions",
            });
        }

        if (selectedOptionId !== null && selectedOptionId < 100000 && !question.options.some((option) => option.optionId === selectedOptionId)) {
            return res.status(422).json({
                success: false,
                data: null,
                message: "selected_option_id does not belong to this question",
            });
        }

        const correctOption = question.options.find((option) => option.isCorrect);

        let isCorrect = null;
        if (answerTypes.has(qTypeUpper)) {
            if (qTypeUpper === "TRUE_FALSE" && question.options.length === 0) {
                // Default fallback if created without options: 100001 = True (default correct), 100002 = False
                isCorrect = selectedOptionId === 100001;
            } else {
                isCorrect = question.options.some((option) => option.optionId === selectedOptionId && option.isCorrect);
            }
        } else if (qTypeUpper === "SHORT_ANSWER" || qTypeUpper === "ESSAY") {
            if (answerText && answerText.trim()) {
                isCorrect = true;
            }
        }

        await prisma.studentPracticeProgress.upsert({
            where: { studentId_questionId: { studentId, questionId } },
            create: {
                studentId,
                questionId,
                selectedOptionId,
                answerText,
                isCorrect,
                isReviewed: true,
                reviewedAt: new Date(),
            },
            update: {
                selectedOptionId,
                answerText,
                isCorrect,
                isReviewed: true,
                reviewedAt: new Date(),
            },
        });

        const fallbackExplanation = correctOption
            ? (correctOption.explanation || `Expected answer / key learning point: ${correctOption.optionText}`)
            : (question.options[0]?.explanation || (qTypeUpper === "TRUE_FALSE" ? "Expected answer: True" : "Question reviewed successfully."));

        const explanationText = question.explanation || fallbackExplanation;

        const selectedOption = question.options.find((opt) => opt.optionId === selectedOptionId);
        let selectedOptionExplanation = selectedOption?.explanation || null;

        if (!selectedOptionExplanation && qTypeUpper === "TRUE_FALSE") {
            if (selectedOptionId === 100001) {
                selectedOptionExplanation = "This statement is correct. See the explanation for details.";
            } else if (selectedOptionId === 100002) {
                selectedOptionExplanation = "This statement is not correct. See the explanation for details.";
            }
        }

        return res.json({
            success: true,
            data: {
                is_correct: isCorrect,
                correct_option_id: correctOption?.optionId || (qTypeUpper === "TRUE_FALSE" ? 100001 : null),
                explanation: explanationText,
                selected_option_id: selectedOptionId,
                selected_option_explanation: selectedOptionExplanation,
                options: question.options.map((opt) => ({
                    option_id: opt.optionId,
                    option_text: opt.optionText,
                    is_correct: opt.isCorrect,
                    explanation: opt.explanation || "",
                })),
            },
        });
    } catch (error) {
        console.error("checkPracticeQuestion error:", error);
        return res.status(500).json({ success: false, data: null, message: "Failed to check practice question" });
    }
}

module.exports = { getPracticeQuestions, checkPracticeQuestion };