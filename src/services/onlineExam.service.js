const prisma = require("../config/db");
const { shuffleArray } = require("./questionSelector.service");
const { buildReview } = require("./attemptReview.service");
const { BadRequestError, NotFoundError, ConflictError } = require("../utils/errors");

/**
 * Online mock exams: a paper of questions answered in the system.
 *
 * An admin attaches a fixed paper to a mock exam (picked from the question bank by type),
 * sets the time limit and pass mark, and publishes it. A candidate (a guest or a student)
 * starts it from their personal session link once the exam opens:
 *
 * - The clock is the server's. A sitting starts when the candidate presses Start and ends at
 *   the earlier of "time allowed" and the exam's end time, whatever their device says.
 * - Answers are saved as they are given, so a refresh or a dropped connection loses nothing.
 * - A sitting that runs out of time is marked by whoever looks at it next (no background job).
 * - One sitting per booking. Marks are counted over the whole paper, so skipped questions score 0.
 *
 * Only single-answer question types are supported: they can be marked automatically.
 */

/** Question types that have options and one correct answer */
const ALLOWED_TYPES = ["MCQ", "SINGLE_CHOICE", "MATCHING", "TRUE_FALSE"];
const DEFAULT_TYPES = ["MCQ", "SINGLE_CHOICE", "TRUE_FALSE"];
const MAX_PAPER_SIZE = 200;

const PAPER_INCLUDE = {
  orderBy: { questionOrder: "asc" },
  include: {
    question: {
      include: {
        options: {
          orderBy: { optionId: "asc" },
          select: { optionId: true, optionText: true, isCorrect: true, explanation: true },
        },
      },
    },
  },
};

// ── Time ────────────────────────────────────────────────────────────────────

function examStart(event) {
  return new Date(event.examDate);
}

/** When the exam closes: its end time, or 3 hours after the start */
function examEnd(event) {
  return event.endsAt ? new Date(event.endsAt) : new Date(examStart(event).getTime() + 3 * 60 * 60 * 1000);
}

/** NOT_OPEN until the start time, OPEN until the end time, then CLOSED */
function examPhase(event, now = new Date()) {
  if (now.getTime() < examStart(event).getTime()) return "NOT_OPEN";
  if (now.getTime() > examEnd(event).getTime()) return "CLOSED";
  return "OPEN";
}

/** The earlier of "time allowed after starting" and the exam's end time */
function deadlineFor(startedAt, event) {
  const end = examEnd(event).getTime();
  if (!event.examDurationMins) return new Date(end);
  return new Date(Math.min(new Date(startedAt).getTime() + event.examDurationMins * 60 * 1000, end));
}

// ── Setting up the paper (admin) ────────────────────────────────────────────

function formatPaper(exam, rows, sittingCount) {
  const questions = rows.map((row, index) => ({
    questionId: row.questionId,
    order: row.questionOrder || index + 1,
    questionText: row.question.questionText,
    questionType: String(row.question.questionType).toLowerCase(),
    marks: Number(row.question.marks) || 0,
    moduleId: row.question.moduleId ?? null,
    options: row.question.options.map((o) => ({ optionId: o.optionId, optionText: o.optionText, isCorrect: o.isCorrect })),
  }));
  return {
    settings: {
      onlineExam: exam.onlineExam,
      examDurationMins: exam.examDurationMins ?? null,
      passMarkPercent: exam.passMarkPercent ?? null,
      showAnswersAfter: exam.showAnswersAfter,
    },
    totalQuestions: questions.length,
    totalMarks: questions.reduce((sum, q) => sum + q.marks, 0),
    /** Once anyone has started, the paper can no longer change */
    locked: sittingCount > 0,
    questions,
  };
}

async function loadExamOrThrow(mockExamId, db) {
  const exam = await db.mockExam.findUnique({ where: { mockExamId } });
  if (!exam) throw new NotFoundError("Mock exam not found");
  return exam;
}

async function getPaper(mockExamId, db = prisma) {
  const exam = await loadExamOrThrow(mockExamId, db);
  const [rows, sittingCount] = await Promise.all([
    db.mockExamQuestion.findMany({ where: { mockExamId }, ...PAPER_INCLUDE }),
    db.mockExamSitting.count({ where: { booking: { mockExamId } } }),
  ]);
  return formatPaper(exam, rows, sittingCount);
}

async function assertPaperEditable(mockExamId, db) {
  const sittings = await db.mockExamSitting.count({ where: { booking: { mockExamId } } });
  if (sittings > 0) {
    throw new ConflictError("Candidates have already started this exam, so its question paper can no longer be changed");
  }
}

/** A question can be marked automatically only with 2+ options and exactly one correct one */
function isGradable(question) {
  const options = question.options || [];
  return options.length >= 2 && options.filter((o) => o.isCorrect).length === 1;
}

/**
 * Build the exam's paper: a random selection from the question bank, the same for every
 * candidate. Replaces any earlier paper (until a candidate has started).
 * @param {object} input - { courseId, moduleId?, category?, questionTypes?, count }
 */
async function generatePaper(mockExamId, input = {}, db = prisma) {
  await loadExamOrThrow(mockExamId, db);
  await assertPaperEditable(mockExamId, db);

  const courseId = Number(input.courseId);
  if (!Number.isInteger(courseId) || courseId < 1) throw new BadRequestError("Choose the course the questions come from");
  const count = Number(input.count);
  if (!Number.isInteger(count) || count < 1 || count > MAX_PAPER_SIZE) {
    throw new BadRequestError(`The number of questions must be between 1 and ${MAX_PAPER_SIZE}`);
  }
  const category = input.category === "final" ? "final" : "modular";
  const types = (Array.isArray(input.questionTypes) && input.questionTypes.length ? input.questionTypes : DEFAULT_TYPES).map((t) =>
    String(t).toUpperCase()
  );
  if (types.some((t) => !ALLOWED_TYPES.includes(t))) {
    throw new BadRequestError(`Question types must be among: ${ALLOWED_TYPES.join(", ")}`);
  }

  const where = { courseId, status: "ACTIVE", category, questionType: { in: types } };
  if (category === "modular" && input.moduleId !== undefined && input.moduleId !== null && input.moduleId !== "") {
    const moduleId = Number(input.moduleId);
    if (!Number.isInteger(moduleId) || moduleId < 1) throw new BadRequestError("Invalid module");
    where.moduleId = moduleId;
  }

  const candidates = await db.questionBank.findMany({
    where,
    include: { options: { select: { optionId: true, isCorrect: true } } },
  });
  const usable = candidates.filter(isGradable);
  if (usable.length < count) {
    throw new ConflictError(
      `Only ${usable.length} question${usable.length === 1 ? "" : "s"} match${usable.length === 1 ? "es" : ""} those choices (questions need at least two options and exactly one correct answer). Ask for fewer, or widen the choices.`
    );
  }

  const chosen = shuffleArray(usable).slice(0, count);
  await db.$transaction(async (tx) => {
    await tx.mockExamQuestion.deleteMany({ where: { mockExamId } });
    await tx.mockExamQuestion.createMany({
      data: chosen.map((q, index) => ({ mockExamId, questionId: q.questionId, questionOrder: index + 1 })),
    });
  });
  return getPaper(mockExamId, db);
}

async function removePaperQuestion(mockExamId, questionId, db = prisma) {
  await loadExamOrThrow(mockExamId, db);
  await assertPaperEditable(mockExamId, db);
  await db.$transaction(async (tx) => {
    const removed = await tx.mockExamQuestion.deleteMany({ where: { mockExamId, questionId } });
    if (removed.count === 0) throw new NotFoundError("That question is not on the paper");
    const rest = await tx.mockExamQuestion.findMany({ where: { mockExamId }, orderBy: { questionOrder: "asc" } });
    for (let i = 0; i < rest.length; i++) {
      if (rest[i].questionOrder !== i + 1) {
        await tx.mockExamQuestion.update({ where: { id: rest[i].id }, data: { questionOrder: i + 1 } });
      }
    }
  });
  return getPaper(mockExamId, db);
}

async function countPaperQuestions(mockExamId, db = prisma) {
  return db.mockExamQuestion.count({ where: { mockExamId } });
}

// ── Marking ─────────────────────────────────────────────────────────────────

/** Pure: mark answers against a paper. Marks count over the whole paper. */
function markSitting(paperRows, answers) {
  const byQuestion = new Map(answers.map((a) => [a.questionId, a]));
  let score = 0;
  let totalMarks = 0;
  const marked = [];
  for (const row of paperRows) {
    const marks = Number(row.question.marks) || 1;
    totalMarks += marks;
    const answer = byQuestion.get(row.questionId);
    if (!answer || answer.selectedOptionId === null || answer.selectedOptionId === undefined) continue;
    const correct = row.question.options.find((o) => o.isCorrect);
    const isCorrect = Boolean(correct && correct.optionId === answer.selectedOptionId);
    if (isCorrect) score += marks;
    marked.push({ id: answer.id, isCorrect });
  }
  const percentage = totalMarks > 0 ? Math.round((score / totalMarks) * 1000) / 10 : 0;
  return { score, totalMarks, percentage, marked };
}

const passedFor = (exam, percentage) =>
  exam.passMarkPercent === null || exam.passMarkPercent === undefined || percentage === null || percentage === undefined
    ? null
    : percentage >= exam.passMarkPercent;

/**
 * Mark a sitting and close it. `endedAt` is when it really ended: the deadline for one that
 * ran out of time, otherwise now. Safe to call twice (a closed sitting is returned as it is).
 */
async function closeSitting(sitting, exam, endedAt, db) {
  if (sitting.submittedAt) return sitting;
  const paper = await db.mockExamQuestion.findMany({ where: { mockExamId: exam.mockExamId }, ...PAPER_INCLUDE });
  const answers = await db.mockExamSittingAnswer.findMany({ where: { sittingId: sitting.id } });
  const result = markSitting(paper, answers);
  await db.$transaction(async (tx) => {
    for (const m of result.marked) {
      await tx.mockExamSittingAnswer.update({ where: { id: m.id }, data: { isCorrect: m.isCorrect } });
    }
    await tx.mockExamSitting.update({
      where: { id: sitting.id },
      data: { submittedAt: endedAt, score: result.score, totalMarks: result.totalMarks, percentage: result.percentage },
    });
  });
  return { ...sitting, submittedAt: endedAt, score: result.score, totalMarks: result.totalMarks, percentage: result.percentage };
}

/** A sitting still in progress after its deadline is marked now, as of its deadline */
async function closeIfDue(sitting, exam, db, now) {
  if (sitting && !sitting.submittedAt && now.getTime() > new Date(sitting.deadlineAt).getTime()) {
    return closeSitting(sitting, exam, new Date(sitting.deadlineAt), db);
  }
  return sitting;
}

// ── A candidate sitting the exam (through their session link) ───────────────

function assertExamPass(loaded) {
  if (loaded.kind !== "mock_exam" || !loaded.event.onlineExam) throw new ConflictError("This booking is not for an online exam");
}

function sittingView(sitting, exam) {
  if (!sitting) return null;
  const submitted = Boolean(sitting.submittedAt);
  return {
    status: submitted ? "SUBMITTED" : "IN_PROGRESS",
    startedAt: sitting.startedAt,
    deadlineAt: sitting.deadlineAt,
    submittedAt: sitting.submittedAt ?? null,
    score: submitted ? sitting.score : null,
    totalMarks: submitted ? sitting.totalMarks : null,
    percentage: submitted ? sitting.percentage : null,
    passed: submitted ? passedFor(exam, sitting.percentage) : null,
  };
}

/** What the guest's page needs to know about the exam: its timing, and their sitting if they have one */
async function describeForPass(loaded, db = prisma, now = new Date()) {
  if (loaded.kind !== "mock_exam" || !loaded.event.onlineExam) return null;
  const { event, booking } = loaded;
  const [totalQuestions, sitting] = await Promise.all([
    countPaperQuestions(event.mockExamId, db),
    db.mockExamSitting.findUnique({ where: { bookingId: booking.bookingId } }),
  ]);
  const current = await closeIfDue(sitting, event, db, now);
  return {
    enabled: true,
    phase: examPhase(event, now),
    startsAt: examStart(event),
    closesAt: examEnd(event),
    serverNow: now,
    totalQuestions,
    durationMins: event.examDurationMins ?? null,
    passMarkPercent: event.passMarkPercent ?? null,
    showAnswersAfter: event.showAnswersAfter,
    sitting: sittingView(current, event),
  };
}

/** The questions a candidate sees: no correct answers, no explanations */
function candidateQuestions(paperRows) {
  return paperRows.map((row, index) => ({
    questionId: row.questionId,
    order: row.questionOrder || index + 1,
    questionText: row.question.questionText,
    questionType: String(row.question.questionType).toLowerCase(),
    marks: Number(row.question.marks) || 0,
    options: row.question.options.map((o) => ({ optionId: o.optionId, optionText: o.optionText })),
  }));
}

function assertOpenToSit(loaded, now) {
  if (loaded.state !== "LIVE") throw new ConflictError("This link is not active");
  if (examPhase(loaded.event, now) === "NOT_OPEN") throw new ConflictError("The exam has not opened yet");
}

/**
 * Start the exam, or carry on with a sitting already in progress (a refresh, another device).
 * @returns {Promise<{serverNow: Date, sitting: object, durationMins: number|null, questions: object[], answers: object}>}
 */
async function startExam(loaded, db = prisma, now = new Date()) {
  assertExamPass(loaded);
  assertOpenToSit(loaded, now);
  const { event, booking } = loaded;

  let sitting = await db.mockExamSitting.findUnique({ where: { bookingId: booking.bookingId } });
  sitting = await closeIfDue(sitting, event, db, now);
  if (sitting && sitting.submittedAt) throw new ConflictError("You have already submitted this exam");

  if (!sitting) {
    if (examPhase(event, now) === "CLOSED") throw new ConflictError("This exam has closed");
    const paperCount = await countPaperQuestions(event.mockExamId, db);
    if (paperCount === 0) throw new ConflictError("The question paper is not ready yet. Please contact the institute.");
    sitting = await db.mockExamSitting.create({
      data: { bookingId: booking.bookingId, startedAt: now, deadlineAt: deadlineFor(now, event) },
    });
  }

  const [paper, saved] = await Promise.all([
    db.mockExamQuestion.findMany({ where: { mockExamId: event.mockExamId }, ...PAPER_INCLUDE }),
    db.mockExamSittingAnswer.findMany({ where: { sittingId: sitting.id } }),
  ]);
  return {
    serverNow: now,
    sitting: sittingView(sitting, event),
    durationMins: event.examDurationMins ?? null,
    questions: candidateQuestions(paper),
    answers: Object.fromEntries(saved.filter((a) => a.selectedOptionId !== null).map((a) => [a.questionId, a.selectedOptionId])),
  };
}

/** Save (or clear, with null) the answer to one question of a sitting in progress */
async function saveAnswer(loaded, { questionId, selectedOptionId }, db = prisma, now = new Date()) {
  assertExamPass(loaded);
  if (loaded.state !== "LIVE") throw new ConflictError("This link is not active");
  const { event, booking } = loaded;

  const sitting = await db.mockExamSitting.findUnique({ where: { bookingId: booking.bookingId } });
  if (!sitting) throw new ConflictError("Start the exam first");
  const current = await closeIfDue(sitting, event, db, now);
  if (current.submittedAt) throw new ConflictError("This exam has already been submitted");

  const qid = Number(questionId);
  const row = await db.mockExamQuestion.findFirst({
    where: { mockExamId: event.mockExamId, questionId: qid },
    include: { question: { include: { options: { select: { optionId: true } } } } },
  });
  if (!row) throw new BadRequestError("That question is not on this exam");

  let optionId = null;
  if (selectedOptionId !== null && selectedOptionId !== undefined) {
    optionId = Number(selectedOptionId);
    if (!row.question.options.some((o) => o.optionId === optionId)) throw new BadRequestError("That answer is not an option of this question");
  }

  await db.mockExamSittingAnswer.upsert({
    where: { sittingId_questionId: { sittingId: sitting.id, questionId: qid } },
    create: { sittingId: sitting.id, questionId: qid, selectedOptionId: optionId, answeredAt: now },
    update: { selectedOptionId: optionId, answeredAt: now },
  });
  return { saved: true };
}

/** The result of a submitted sitting, with the review if the exam allows it */
async function buildResult(loaded, sitting, db) {
  const { event } = loaded;
  const result = {
    status: "SUBMITTED",
    submittedAt: sitting.submittedAt,
    score: sitting.score,
    totalMarks: sitting.totalMarks,
    percentage: sitting.percentage,
    passMarkPercent: event.passMarkPercent ?? null,
    passed: passedFor(event, sitting.percentage),
    review: null,
  };
  if (event.showAnswersAfter) {
    const [paper, answers] = await Promise.all([
      db.mockExamQuestion.findMany({ where: { mockExamId: event.mockExamId }, ...PAPER_INCLUDE }),
      db.mockExamSittingAnswer.findMany({ where: { sittingId: sitting.id }, include: { question: { include: { options: PAPER_INCLUDE.include.question.include.options } } } }),
    ]);
    result.review = buildReview({
      id: sitting.id,
      attemptNumber: 1,
      status: "submitted",
      submittedAt: sitting.submittedAt,
      score: sitting.score,
      totalMarks: sitting.totalMarks,
      percentage: sitting.percentage,
      mockExam: { examSource: "online_exam", questions: paper },
      answers: answers.map((a) => ({ ...a, answerText: null })),
    });
  }
  return result;
}

/** Hand in the exam. Returns the result (and a record of when it was submitted). */
async function submitExam(loaded, db = prisma, now = new Date(), { onSubmitted } = {}) {
  assertExamPass(loaded);
  if (loaded.state !== "LIVE") throw new ConflictError("This link is not active");
  const { event, booking } = loaded;

  let sitting = await db.mockExamSitting.findUnique({ where: { bookingId: booking.bookingId } });
  if (!sitting) throw new ConflictError("Start the exam first");

  let justSubmitted = false;
  if (!sitting.submittedAt) {
    // Handing in late marks only what was saved by the deadline, as of the deadline
    const late = now.getTime() > new Date(sitting.deadlineAt).getTime();
    sitting = await closeSitting(sitting, event, late ? new Date(sitting.deadlineAt) : now, db);
    justSubmitted = true;
  }
  const result = await buildResult(loaded, sitting, db);
  if (justSubmitted && onSubmitted) {
    Promise.resolve()
      .then(() => onSubmitted({ booking, event, result }))
      .catch((err) => console.error("[online-exam] result email failed:", err.message));
  }
  return result;
}

/** A submitted sitting's result, while the link is active */
async function getResult(loaded, db = prisma, now = new Date()) {
  assertExamPass(loaded);
  if (loaded.state !== "LIVE") throw new ConflictError("This link is not active");
  const { event, booking } = loaded;
  let sitting = await db.mockExamSitting.findUnique({ where: { bookingId: booking.bookingId } });
  sitting = await closeIfDue(sitting, event, db, now);
  if (!sitting || !sitting.submittedAt) throw new ConflictError("There is no result yet: the exam has not been submitted");
  return buildResult(loaded, sitting, db);
}

// ── Results (admin) ─────────────────────────────────────────────────────────

/** Every paid booking of an online exam with how their sitting went */
async function listResults(mockExamId, db = prisma, now = new Date()) {
  const exam = await loadExamOrThrow(mockExamId, db);
  const bookings = await db.mockExamBooking.findMany({
    where: { mockExamId, status: "PAID" },
    include: { sitting: true },
    orderBy: [{ slotNumber: "asc" }, { bookingId: "asc" }],
  });

  const rows = [];
  for (const booking of bookings) {
    const sitting = await closeIfDue(booking.sitting, exam, db, now);
    const view = sittingView(sitting, exam);
    rows.push({
      bookingId: booking.bookingId,
      slotNumber: booking.slotNumber,
      firstName: booking.firstName,
      lastName: booking.lastName,
      email: booking.email,
      source: booking.source,
      status: view ? view.status : "NOT_STARTED",
      startedAt: view?.startedAt ?? null,
      submittedAt: view?.submittedAt ?? null,
      score: view?.score ?? null,
      totalMarks: view?.totalMarks ?? null,
      percentage: view?.percentage ?? null,
      passed: view?.passed ?? null,
    });
  }
  const submitted = rows.filter((r) => r.status === "SUBMITTED");
  return {
    passMarkPercent: exam.passMarkPercent ?? null,
    summary: {
      candidates: rows.length,
      notStarted: rows.filter((r) => r.status === "NOT_STARTED").length,
      inProgress: rows.filter((r) => r.status === "IN_PROGRESS").length,
      submitted: submitted.length,
      passed: submitted.filter((r) => r.passed === true).length,
      averagePercentage: submitted.length
        ? Math.round((submitted.reduce((sum, r) => sum + (r.percentage || 0), 0) / submitted.length) * 10) / 10
        : null,
    },
    results: rows,
  };
}

module.exports = {
  ALLOWED_TYPES,
  examPhase,
  examEnd,
  deadlineFor,
  markSitting,
  getPaper,
  generatePaper,
  removePaperQuestion,
  countPaperQuestions,
  describeForPass,
  startExam,
  saveAnswer,
  submitExam,
  getResult,
  listResults,
};
