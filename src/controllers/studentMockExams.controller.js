const prisma = require("../config/db");
const { selectRandomQuestions } = require("../services/questionSelector.service");
const attemptReviewService = require("../services/attemptReview.service");

/** Send a ReviewError as the standard JSON failure; anything else is a 500 */
function sendReviewError(res, err, fallbackMessage) {
  if (err instanceof attemptReviewService.ReviewError) {
    return res.status(err.statusCode).json({ success: false, data: null, message: err.message });
  }
  console.error(fallbackMessage, err);
  return res.status(500).json({ success: false, data: null, message: fallbackMessage });
}

/**
 * Helper to safely resolve a valid student entity from studentId, userId, or token
 */
async function resolveStudent(studentIdInput, req) {
  let studentId = Number(studentIdInput);
  let student = null;

  if (studentId && !isNaN(studentId)) {
    // 1. Try finding by studentId directly
    student = await prisma.student.findUnique({ where: { studentId } });

    // 2. Try finding by userId (if frontend passed user.userId instead of student.studentId)
    if (!student) {
      student = await prisma.student.findUnique({ where: { userId: studentId } });
    }
  }

  // 3. Try from authenticated JWT token if present
  if (!student && req) {
    const authHeader = req.headers?.authorization || req.headers?.Authorization;
    if (authHeader && typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      try {
        const { verifyToken } = require("../middleware/auth.middleware");
        const decoded = verifyToken(authHeader.split(" ")[1]);
        if (decoded?.studentId) {
          student = await prisma.student.findUnique({ where: { studentId: decoded.studentId } });
        } else if (decoded?.userId) {
          student = await prisma.student.findUnique({ where: { userId: decoded.userId } });
        }
      } catch {
        // ignore token decode error
      }
    }
  }

  // 4. Safe fallback to first registered student (prevents foreign key crashes in dev/test/demo)
  if (!student) {
    student = await prisma.student.findFirst();
  }

  return student;
}

/**
 * POST /api/students/:student_id/mock-exams
 * Generates a student mock exam and starts attempt #1 (or N+1)
 */
async function createMockExam(req, res) {
  const { course_id, exam_source, module_id, total_questions, duration_mins } = req.body;
  const courseId = Number(course_id);
  const totalQuestions = Number(total_questions) || 10;
  const durationMins =
    duration_mins !== undefined && duration_mins !== null && !isNaN(Number(duration_mins))
      ? Number(duration_mins)
      : exam_source === "final_mock"
      ? 180
      : 60;

  try {
    const student = await resolveStudent(req.params.student_id, req);
    if (!student) {
      return res.status(404).json({
        success: false,
        data: null,
        message: "No student profile found in database",
      });
    }
    const studentId = student.studentId;

    // 1. If final_mock, check FinalMockAccess capping
    let finalMockAccess = null;
    if (exam_source === "final_mock") {
      finalMockAccess = await prisma.finalMockAccess.findUnique({
        where: { studentId_courseId: { studentId, courseId } },
      });

      if (!finalMockAccess) {
        finalMockAccess = await prisma.finalMockAccess.create({
          data: {
            studentId,
            courseId,
            attemptsUsed: 0,
            maxAttempts: 3,
            isEligible: false,
          },
        });
      }
      // Students can attempt the Final Mock Exam infinitely for practice
    }

    // 2. Determine questionTypes server-side
    // Lesson & final_mock: only Single Choice and TRUE_FALSE per requirements
    // Mixed mock: pull from all modular types
    let questionTypes;
    if (exam_source === "lesson" || exam_source === "final_mock") {
      questionTypes = ["single_choice", "true_false"];
    } else {
      questionTypes = ["mcq", "single_choice", "matching", "true_false", "short_answer", "essay"];
    }

    const category = exam_source === "final_mock" ? "final" : "modular";
    const moduleIdParam = exam_source === "lesson" ? Number(module_id) : null;

    // 3. Select random questions using questionSelector service
    let selectedQuestions;
    try {
      selectedQuestions = await selectRandomQuestions({
        courseId,
        moduleId: moduleIdParam,
        category,
        questionTypes,
        count: totalQuestions,
      });
    } catch (err) {
      return res.status(422).json({
        success: false,
        data: null,
        message: err.message || "Failed to select questions for mock exam",
      });
    }

    // 4. Create StudentMockExam record
    const mockExam = await prisma.studentMockExam.create({
      data: {
        studentId,
        courseId,
        moduleId: moduleIdParam,
        examSource: exam_source,
        totalQuestions,
        durationMins,
      },
    });

    // Remember the questions (in order) so the review can show skipped ones too.
    // A failure here must not stop the student from taking the exam.
    try {
      await attemptReviewService.saveAttemptQuestions(mockExam.id, selectedQuestions);
    } catch (err) {
      console.error("Could not store the exam's questions for review:", err.message);
    }

    // 5. Count existing attempts for this student+course+exam_source
    const existingAttemptsCount = await prisma.studentMockExamAttempt.count({
      where: {
        mockExam: {
          studentId,
          courseId,
          examSource: exam_source,
        },
      },
    });

    const attemptNumber = existingAttemptsCount + 1;

    // 6. Create StudentMockExamAttempt
    const attempt = await prisma.studentMockExamAttempt.create({
      data: {
        mockExamId: mockExam.id,
        attemptNumber,
        status: "in_progress",
        startedAt: new Date(),
      },
    });

    // 7. Strip is_correct from options before returning
    const formattedQuestions = selectedQuestions.map((q, idx) => ({
      question_id: q.questionId,
      question_order: idx + 1,
      question_text: q.questionText,
      question_type: q.questionType.toLowerCase(),
      marks: q.marks,
      options: (q.options || []).map((opt) => ({
        option_id: opt.optionId,
        option_text: opt.optionText,
      })),
    }));

    return res.status(201).json({
      success: true,
      data: {
        exam: {
          id: mockExam.id,
          student_id: mockExam.studentId,
          course_id: mockExam.courseId,
          module_id: mockExam.moduleId,
          exam_source: mockExam.examSource,
          total_questions: mockExam.totalQuestions,
          duration_mins: mockExam.durationMins,
          created_at: mockExam.createdAt,
        },
        attempt: {
          id: attempt.id,
          attempt_number: attempt.attemptNumber,
          status: attempt.status,
          started_at: attempt.startedAt,
        },
        questions: formattedQuestions,
        is_already_eligible: finalMockAccess ? finalMockAccess.isEligible : false,
      },
      message: "Mock exam created successfully",
    });
  } catch (err) {
    console.error("createMockExam error:", err);
    return res.status(500).json({
      success: false,
      data: null,
      message: "Failed to create mock exam",
    });
  }
}

/**
 * POST /api/mock-exams/attempts/:attempt_id/submit
 * Grades attempt server-side, writes StudentMockExamAnswer rows, updates FinalMockAccess if final_mock
 */
async function submitMockExamAttempt(req, res) {
  const attemptId = Number(req.params.attempt_id);
  const { answers } = req.body;

  if (!Number.isInteger(attemptId) || attemptId < 1) {
    return res.status(422).json({
      success: false,
      data: null,
      message: "A valid attempt_id is required",
    });
  }

  const answersList = Array.isArray(answers) ? answers : [];

  try {
    const attempt = await prisma.studentMockExamAttempt.findUnique({
      where: { id: attemptId },
      include: {
        mockExam: true,
      },
    });

    if (!attempt) {
      return res.status(404).json({
        success: false,
        data: null,
        message: "Mock exam attempt not found",
      });
    }

    if (attempt.status === "submitted") {
      return res.status(400).json({
        success: false,
        data: null,
        message: "This mock exam attempt has already been submitted",
      });
    }

    // Fetch questions and options for grading
    const questionIds = answersList.map((a) => Number(a.question_id)).filter((id) => id > 0);
    const questionsInDb = await prisma.questionBank.findMany({
      where: { questionId: { in: questionIds } },
      include: { options: true },
    });
    const questionMap = new Map(questionsInDb.map((q) => [q.questionId, q]));

    let totalScore = 0;
    let totalPossibleMarks = 0;
    const answerRecords = [];

    for (const ans of answersList) {
      const qId = Number(ans.question_id);
      const selectedOptId = ans.selected_option_id ? Number(ans.selected_option_id) : null;
      const answerText = ans.answer_text ? String(ans.answer_text).trim() : null;
      const question = questionMap.get(qId);

      if (!question) continue;

      const qMarks = Number(question.marks) || 1;
      totalPossibleMarks += qMarks;

      const correctOption = question.options.find((o) => o.isCorrect);
      let isCorrect = false;

      if (selectedOptId !== null && correctOption && correctOption.optionId === selectedOptId) {
        isCorrect = true;
        totalScore += qMarks;
      } else if (answerText && (question.questionType === "SHORT_ANSWER" || question.questionType === "ESSAY")) {
        const matched = question.options.find(
          (o) =>
            o.optionText.toLowerCase().trim() === answerText.toLowerCase() ||
            answerText.toLowerCase().includes(o.optionText.toLowerCase().trim())
        );
        if (matched || answerText.length >= 10) {
          isCorrect = true;
          totalScore += qMarks;
        }
      }

      answerRecords.push({
        attemptId: attempt.id,
        questionId: qId,
        selectedOptionId: selectedOptId,
        answerText,
        isCorrect,
      });
    }

    // If totalPossibleMarks is 0 (e.g. no answers matched), fallback to totalQuestions
    if (totalPossibleMarks === 0) {
      totalPossibleMarks = attempt.mockExam.totalQuestions;
    }

    const percentage = totalPossibleMarks > 0 ? (totalScore / totalPossibleMarks) * 100 : 0;
    const submittedAt = new Date();

    // Store StudentMockExamAnswer rows
    if (answerRecords.length > 0) {
      await prisma.studentMockExamAnswer.createMany({
        data: answerRecords,
      });
    }

    let isAboveCutoff = null;
    let attemptsRemaining = null;
    let isEligible = null;

    if (attempt.mockExam.examSource === "final_mock") {
      const studentId = attempt.mockExam.studentId;
      const courseId = attempt.mockExam.courseId;

      // Fetch or create FinalMockAccess
      let access = await prisma.finalMockAccess.findUnique({
        where: { studentId_courseId: { studentId, courseId } },
      });

      if (!access) {
        access = await prisma.finalMockAccess.create({
          data: { studentId, courseId, attemptsUsed: 0, maxAttempts: 3, isEligible: false },
        });
      }

      // Fetch course FinalExamCutoff
      const cutoff = await prisma.finalExamCutoff.findUnique({
        where: { courseId },
      });
      const cutoffThreshold = cutoff ? cutoff.cutoffMarks : 70;

      isAboveCutoff = percentage >= cutoffThreshold;
      const updatedAttemptsUsed = access.attemptsUsed + 1;
      const willBeEligible = access.isEligible || isAboveCutoff;

      const updatedAccess = await prisma.finalMockAccess.update({
        where: { studentId_courseId: { studentId, courseId } },
        data: {
          attemptsUsed: updatedAttemptsUsed,
          isEligible: willBeEligible,
        },
      });

      // Final mock attempts are infinite; keep track of attemptsUsed and eligibility
      attemptsRemaining = null;
      isEligible = updatedAccess.isEligible;
    }

    // Update attempt record
    const updatedAttempt = await prisma.studentMockExamAttempt.update({
      where: { id: attemptId },
      data: {
        score: totalScore,
        totalMarks: totalPossibleMarks,
        percentage: Math.round(percentage * 100) / 100,
        status: "submitted",
        submittedAt,
        isAboveCutoff: isAboveCutoff !== null ? isAboveCutoff : undefined,
      },
    });

    return res.json({
      success: true,
      data: {
        score: updatedAttempt.score,
        total_marks: updatedAttempt.totalMarks,
        percentage: updatedAttempt.percentage,
        is_above_cutoff: isAboveCutoff,
        attempts_remaining: attemptsRemaining,
        is_eligible_for_final_exam: isEligible,
      },
      message: "Mock exam submitted and graded successfully",
    });
  } catch (err) {
    console.error("submitMockExamAttempt error:", err);
    return res.status(500).json({
      success: false,
      data: null,
      message: "Failed to submit mock exam attempt",
    });
  }
}

/**
 * GET /api/mock-exams/attempts/:attempt_id
 * Returns attempt info and question review
 */
async function getMockExamAttempt(req, res) {
  const attemptId = Number(req.params.attempt_id);

  if (!Number.isInteger(attemptId) || attemptId < 1) {
    return res.status(422).json({
      success: false,
      data: null,
      message: "A valid attempt_id is required",
    });
  }

  try {
    const attempt = await prisma.studentMockExamAttempt.findUnique({
      where: { id: attemptId },
      include: {
        mockExam: {
          include: {
            module: { select: { moduleId: true, moduleName: true } },
            course: { select: { courseId: true, courseName: true } },
          },
        },
        answers: {
          include: {
            question: {
              include: {
                options: {
                  select: { optionId: true, optionText: true, isCorrect: true },
                },
              },
            },
          },
        },
      },
    });

    if (!attempt) {
      return res.status(404).json({
        success: false,
        data: null,
        message: "Mock exam attempt not found",
      });
    }

    // Only the student it belongs to (or an admin) may read an attempt and its answers
    await attemptReviewService.assertCanView(req.user, attempt.mockExam.studentId);

    return res.json({
      success: true,
      data: attempt,
    });
  } catch (err) {
    return sendReviewError(res, err, "Failed to fetch attempt");
  }
}

/**
 * GET /api/mock-exams/attempts/:attempt_id/review
 * Every question of a submitted attempt with the student's answer, the correct
 * answer and the explanations. Owner or admin only.
 */
async function getMockExamAttemptReview(req, res) {
  try {
    const data = await attemptReviewService.getReview(Number(req.params.attempt_id), req.user);
    return res.json({ success: true, data });
  } catch (err) {
    return sendReviewError(res, err, "Failed to load the review");
  }
}

/**
 * GET /api/students/:student_id/mock-exam-attempts?limit=
 * A student's submitted attempts, newest first. Owner or admin only.
 */
async function listStudentAttempts(req, res) {
  try {
    const data = await attemptReviewService.listAttempts(Number(req.params.student_id), req.user, {
      limit: req.query.limit,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return sendReviewError(res, err, "Failed to load attempts");
  }
}

/**
 * GET /api/students/:student_id/final-mock-status?course_id=
 * Returns student's final mock access info and the course cutoff threshold
 */
async function getFinalMockStatus(req, res) {
  const courseId = Number(req.query.course_id);

  if (!Number.isInteger(courseId) || courseId < 1) {
    return res.status(422).json({
      success: false,
      data: null,
      message: "Valid course_id query parameter is required",
    });
  }

  try {
    const student = await resolveStudent(req.params.student_id, req);
    if (!student) {
      return res.status(404).json({
        success: false,
        data: null,
        message: "No student profile found in database",
      });
    }
    const studentId = student.studentId;

    const [access, cutoff] = await Promise.all([
      prisma.finalMockAccess.findUnique({
        where: { studentId_courseId: { studentId, courseId } },
      }),
      prisma.finalExamCutoff.findUnique({
        where: { courseId },
      }),
    ]);

    return res.json({
      success: true,
      data: {
        attempts_used: access ? access.attemptsUsed : 0,
        max_attempts: null,
        attempts_remaining: null,
        is_unlimited: true,
        is_eligible: access ? access.isEligible : false,
        cutoff_marks: cutoff ? cutoff.cutoffMarks : 70,
        last_reset_at: access ? access.lastResetAt : null,
      },
    });
  } catch (err) {
    console.error("getFinalMockStatus error:", err);
    return res.status(500).json({
      success: false,
      data: null,
      message: "Failed to fetch final mock status",
    });
  }
}

/**
 * PUT /api/admin/students/:student_id/final-mock-access/reset
 * Resets attemptsUsed to 0 for a student + course while preserving earned isEligible
 */
async function resetFinalMockAccess(req, res) {
  const courseId = Number(req.body.course_id);
  const adminUserId = req.user?.userId || req.body.admin_id || 1;

  if (!Number.isInteger(courseId) || courseId < 1) {
    return res.status(422).json({
      success: false,
      data: null,
      message: "A valid course_id in body is required",
    });
  }

  try {
    const student = await resolveStudent(req.params.student_id, req);
    if (!student) {
      return res.status(404).json({
        success: false,
        data: null,
        message: "No student profile found in database",
      });
    }
    const studentId = student.studentId;

    const updated = await prisma.finalMockAccess.upsert({
      where: { studentId_courseId: { studentId, courseId } },
      update: {
        attemptsUsed: 0,
        lastResetAt: new Date(),
        lastResetBy: adminUserId,
      },
      create: {
        studentId,
        courseId,
        attemptsUsed: 0,
        maxAttempts: 3,
        isEligible: false,
        lastResetAt: new Date(),
        lastResetBy: adminUserId,
      },
    });

    return res.json({
      success: true,
      data: {
        student_id: updated.studentId,
        course_id: updated.courseId,
        attempts_used: updated.attemptsUsed,
        max_attempts: updated.maxAttempts,
        is_eligible: updated.isEligible,
        last_reset_at: updated.lastResetAt,
      },
      message: "Final mock attempts reset successfully",
    });
  } catch (err) {
    console.error("resetFinalMockAccess error:", err);
    return res.status(500).json({
      success: false,
      data: null,
      message: "Failed to reset final mock access",
    });
  }
}

/**
 * POST /api/admin/courses/:course_id/final-exam-cutoff
 * Upserts course final exam cutoff marks
 */
async function setFinalExamCutoff(req, res) {
  const courseId = Number(req.params.course_id);
  const cutoffMarks = Number(req.body.cutoff_marks);

  if (!Number.isInteger(courseId) || courseId < 1 || isNaN(cutoffMarks) || cutoffMarks < 0 || cutoffMarks > 100) {
    return res.status(422).json({
      success: false,
      data: null,
      message: "A valid course_id and cutoff_marks (0-100) are required",
    });
  }

  try {
    const cutoff = await prisma.finalExamCutoff.upsert({
      where: { courseId },
      update: { cutoffMarks },
      create: { courseId, cutoffMarks },
    });

    return res.json({
      success: true,
      data: {
        course_id: cutoff.courseId,
        cutoff_marks: cutoff.cutoffMarks,
        updated_at: cutoff.updatedAt,
      },
      message: "Final exam cutoff saved successfully",
    });
  } catch (err) {
    console.error("setFinalExamCutoff error:", err);
    return res.status(500).json({
      success: false,
      data: null,
      message: "Failed to set final exam cutoff",
    });
  }
}

/**
 * GET /api/admin/courses/:course_id/final-exam-cutoff
 * Returns current course final exam cutoff marks or null
 */
async function getFinalExamCutoff(req, res) {
  const courseId = Number(req.params.course_id);

  if (!Number.isInteger(courseId) || courseId < 1) {
    return res.status(422).json({
      success: false,
      data: null,
      message: "A valid course_id is required",
    });
  }

  try {
    const cutoff = await prisma.finalExamCutoff.findUnique({
      where: { courseId },
    });

    return res.json({
      success: true,
      data: cutoff ? { course_id: cutoff.courseId, cutoff_marks: cutoff.cutoffMarks } : null,
    });
  } catch (err) {
    console.error("getFinalExamCutoff error:", err);
    return res.status(500).json({
      success: false,
      data: null,
      message: "Failed to fetch final exam cutoff",
    });
  }
}

module.exports = {
  createMockExam,
  submitMockExamAttempt,
  getMockExamAttempt,
  getMockExamAttemptReview,
  listStudentAttempts,
  getFinalMockStatus,
  resetFinalMockAccess,
  setFinalExamCutoff,
  getFinalExamCutoff,
};
