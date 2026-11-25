const prisma = require("../config/db");

// Classification threshold constants (easy to tune later)
const MIN_QUESTIONS_FOR_CLASSIFICATION = 5;
const WEAK_THRESHOLD_PCT = 50;
const STRONG_THRESHOLD_PCT = 75;

/**
 * Classifies strength based on accuracy and question volume
 */
function classifyStrength(attempted, accuracyPct) {
  if (attempted < MIN_QUESTIONS_FOR_CLASSIFICATION) {
    return "insufficient_data";
  }
  if (accuracyPct < WEAK_THRESHOLD_PCT) {
    return "weak";
  }
  if (accuracyPct <= STRONG_THRESHOLD_PCT) {
    return "moderate";
  }
  return "strong";
}

/**
 * GET /api/students/:student_id/analytics/module-strength?course_id=
 * Computes per-module accuracy and strength classification from Practice Progress + Mock Exam Answers
 */
async function getStudentModuleStrength(req, res) {
  const studentId = Number(req.params.student_id);
  const courseId = Number(req.query.course_id);

  if (!Number.isInteger(studentId) || studentId < 1 || !Number.isInteger(courseId) || courseId < 1) {
    return res.status(422).json({
      success: false,
      data: null,
      message: "Valid student_id and course_id query parameter are required",
    });
  }

  try {
    // 1. Fetch all modules in the course
    const modules = await prisma.module.findMany({
      where: { courseId, status: "ACTIVE" },
      orderBy: { moduleOrder: "asc" },
      select: { moduleId: true, moduleName: true },
    });

    if (modules.length === 0) {
      return res.json({ success: true, data: { modules: [] } });
    }

    const moduleIds = modules.map((m) => m.moduleId);

    // 2. Fetch student's practice questions progress in this course
    const practiceProgress = await prisma.studentPracticeProgress.findMany({
      where: {
        studentId,
        isReviewed: true,
        question: {
          courseId,
          moduleId: { in: moduleIds },
        },
      },
      select: {
        isCorrect: true,
        question: { select: { moduleId: true } },
      },
    });

    // 3. Fetch student's mock exam answers for lesson & mixed_mock in this course
    const mockExamAnswers = await prisma.studentMockExamAnswer.findMany({
      where: {
        attempt: {
          mockExam: {
            studentId,
            courseId,
            examSource: { in: ["lesson", "mixed_mock"] },
          },
        },
        question: {
          courseId,
          moduleId: { in: moduleIds },
        },
      },
      select: {
        isCorrect: true,
        question: { select: { moduleId: true } },
      },
    });

    // 4. Group by module
    const moduleStats = new Map();
    for (const mod of modules) {
      moduleStats.set(mod.moduleId, {
        module_id: mod.moduleId,
        module_name: mod.moduleName,
        attempted: 0,
        correct: 0,
      });
    }

    for (const item of practiceProgress) {
      const mId = item.question?.moduleId;
      if (mId && moduleStats.has(mId)) {
        const stat = moduleStats.get(mId);
        stat.attempted += 1;
        if (item.isCorrect) stat.correct += 1;
      }
    }

    for (const item of mockExamAnswers) {
      const mId = item.question?.moduleId;
      if (mId && moduleStats.has(mId)) {
        const stat = moduleStats.get(mId);
        stat.attempted += 1;
        if (item.isCorrect) stat.correct += 1;
      }
    }

    // 5. Compute percentage and classification per module
    const result = Array.from(moduleStats.values()).map((stat) => {
      const accuracyPct = stat.attempted > 0 ? Math.round((stat.correct / stat.attempted) * 100) : 0;
      const strength = classifyStrength(stat.attempted, accuracyPct);

      return {
        module_id: stat.module_id,
        module_name: stat.module_name,
        questions_attempted: stat.attempted,
        correct_count: stat.correct,
        accuracy_pct: accuracyPct,
        strength,
      };
    });

    return res.json({
      success: true,
      data: {
        course_id: courseId,
        student_id: studentId,
        modules: result,
      },
    });
  } catch (err) {
    console.error("getStudentModuleStrength error:", err);
    return res.status(500).json({
      success: false,
      data: null,
      message: "Failed to compute student module strength",
    });
  }
}

/**
 * GET /api/students/:student_id/analytics/final-mock-trend?course_id=
 * Returns chronological final mock exam attempts progression
 */
async function getStudentFinalMockTrend(req, res) {
  const studentId = Number(req.params.student_id);
  const courseId = Number(req.query.course_id);

  if (!Number.isInteger(studentId) || studentId < 1 || !Number.isInteger(courseId) || courseId < 1) {
    return res.status(422).json({
      success: false,
      data: null,
      message: "Valid student_id and course_id query parameter are required",
    });
  }

  try {
    const attempts = await prisma.studentMockExamAttempt.findMany({
      where: {
        mockExam: {
          studentId,
          courseId,
          examSource: "final_mock",
        },
        status: "submitted",
      },
      orderBy: { attemptNumber: "asc" },
      select: {
        id: true,
        attemptNumber: true,
        score: true,
        totalMarks: true,
        percentage: true,
        isAboveCutoff: true,
        submittedAt: true,
      },
    });

    const cutoff = await prisma.finalExamCutoff.findUnique({
      where: { courseId },
    });

    return res.json({
      success: true,
      data: {
        course_id: courseId,
        student_id: studentId,
        cutoff_marks: cutoff ? cutoff.cutoffMarks : 70,
        attempts: attempts.map((a) => ({
          attempt_id: a.id,
          attempt_number: a.attemptNumber,
          score: a.score,
          total_marks: a.totalMarks,
          percentage: a.percentage,
          is_above_cutoff: a.isAboveCutoff,
          submitted_at: a.submittedAt,
        })),
      },
    });
  } catch (err) {
    console.error("getStudentFinalMockTrend error:", err);
    return res.status(500).json({
      success: false,
      data: null,
      message: "Failed to fetch final mock trend",
    });
  }
}

/**
 * GET /api/admin/courses/:course_id/analytics/cohort-module-strength
 * Cohort view: average accuracy and count of weak students per module across course
 */
async function getCohortModuleStrength(req, res) {
  const courseId = Number(req.params.course_id);

  if (!Number.isInteger(courseId) || courseId < 1) {
    return res.status(422).json({
      success: false,
      data: null,
      message: "A valid course_id is required",
    });
  }

  try {
    const modules = await prisma.module.findMany({
      where: { courseId, status: "ACTIVE" },
      orderBy: { moduleOrder: "asc" },
      select: { moduleId: true, moduleName: true },
    });

    if (modules.length === 0) {
      return res.json({ success: true, data: { modules: [] } });
    }

    const moduleIds = modules.map((m) => m.moduleId);

    // Fetch practice progress across course
    const practiceProgress = await prisma.studentPracticeProgress.findMany({
      where: {
        isReviewed: true,
        question: {
          courseId,
          moduleId: { in: moduleIds },
        },
      },
      select: {
        studentId: true,
        isCorrect: true,
        question: { select: { moduleId: true } },
      },
    });

    // Fetch mock exam answers across course
    const mockAnswers = await prisma.studentMockExamAnswer.findMany({
      where: {
        attempt: {
          mockExam: {
            courseId,
            examSource: { in: ["lesson", "mixed_mock"] },
          },
        },
        question: {
          courseId,
          moduleId: { in: moduleIds },
        },
      },
      select: {
        attempt: { select: { mockExam: { select: { studentId: true } } } },
        isCorrect: true,
        question: { select: { moduleId: true } },
      },
    });

    // Map: moduleId -> Map(studentId -> { attempted, correct })
    const moduleStudentMap = new Map();
    for (const m of modules) {
      moduleStudentMap.set(m.moduleId, new Map());
    }

    for (const item of practiceProgress) {
      const mId = item.question?.moduleId;
      const sId = item.studentId;
      if (mId && moduleStudentMap.has(mId)) {
        const studentMap = moduleStudentMap.get(mId);
        if (!studentMap.has(sId)) studentMap.set(sId, { attempted: 0, correct: 0 });
        const stat = studentMap.get(sId);
        stat.attempted += 1;
        if (item.isCorrect) stat.correct += 1;
      }
    }

    for (const item of mockAnswers) {
      const mId = item.question?.moduleId;
      const sId = item.attempt?.mockExam?.studentId;
      if (mId && sId && moduleStudentMap.has(mId)) {
        const studentMap = moduleStudentMap.get(mId);
        if (!studentMap.has(sId)) studentMap.set(sId, { attempted: 0, correct: 0 });
        const stat = studentMap.get(sId);
        stat.attempted += 1;
        if (item.isCorrect) stat.correct += 1;
      }
    }

    // Build per-module cohort metrics
    const result = modules.map((mod) => {
      const studentMap = moduleStudentMap.get(mod.moduleId);
      const studentStats = Array.from(studentMap.values());

      let totalCohortAttempted = 0;
      let totalCohortCorrect = 0;
      let weakStudentsCount = 0;

      for (const st of studentStats) {
        totalCohortAttempted += st.attempted;
        totalCohortCorrect += st.correct;
        const studentAcc = st.attempted > 0 ? (st.correct / st.attempted) * 100 : 0;
        if (classifyStrength(st.attempted, studentAcc) === "weak") {
          weakStudentsCount += 1;
        }
      }

      const averageAccuracyPct =
        totalCohortAttempted > 0 ? Math.round((totalCohortCorrect / totalCohortAttempted) * 100) : 0;

      return {
        module_id: mod.moduleId,
        module_name: mod.moduleName,
        total_questions_attempted: totalCohortAttempted,
        total_correct_count: totalCohortCorrect,
        average_accuracy_pct: averageAccuracyPct,
        weak_students_count: weakStudentsCount,
        total_students_attempted: studentStats.length,
      };
    });

    return res.json({
      success: true,
      data: {
        course_id: courseId,
        modules: result,
      },
    });
  } catch (err) {
    console.error("getCohortModuleStrength error:", err);
    return res.status(500).json({
      success: false,
      data: null,
      message: "Failed to compute cohort module strength",
    });
  }
}

module.exports = {
  getStudentModuleStrength,
  getStudentFinalMockTrend,
  getCohortModuleStrength,
};
