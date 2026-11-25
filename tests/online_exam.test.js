/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Online mock exams: building the paper, a candidate's timed sitting through their
 * session link (start, resume, save answers, hand in, marking), the server clock, and
 * the admin's results.
 *
 * This suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon: the database is a small fake that
 * is passed to the service.
 *
 * Run: node tests/online_exam.test.js
 */

const assert = require("assert");

// Prevent src/config/db.js from instantiating pg.Pool or connecting anywhere
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = { id: dbModulePath, filename: dbModulePath, loaded: true, exports: {} };

const service = require("../src/services/onlineExam.service");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed++;
    console.log(`  ❌ ${name}\n     ${error.message}`);
  }
}

async function expectStatus(promise, statusCode, messagePart) {
  let caught = null;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `expected an error with status ${statusCode}`);
  assert.strictEqual(caught.statusCode, statusCode, `status: ${caught.message}`);
  if (messagePart) assert.ok(caught.message.includes(messagePart), `message: ${caught.message}`);
}

// ── A small fake database ───────────────────────────────────────────────────

const MIN = 60e3;
const HOUR = 3600e3;
const T0 = new Date("2026-11-01T10:00:00Z"); // the exam opens
const at = (ms) => new Date(T0.getTime() + ms);

/** A question with options; `correct` is the index of the correct option */
function makeQuestion(id, { type = "SINGLE_CHOICE", correct = 0, marks = 1, optionCount = 3, moduleId = 1, courseId = 1, category = "modular", explain = true } = {}) {
  return {
    questionId: id,
    courseId,
    moduleId,
    category,
    status: "ACTIVE",
    questionType: type,
    questionText: `Question ${id}?`,
    marks,
    explanation: explain ? `Overall explanation ${id}` : null,
    options: Array.from({ length: optionCount }, (_, i) => ({
      optionId: id * 10 + i,
      questionId: id,
      optionText: `Option ${i}`,
      isCorrect: i === correct,
      explanation: explain ? `Why option ${i}` : null,
    })),
  };
}

function makeEvent(overrides = {}) {
  return {
    mockExamId: 5,
    title: "Online MCQ Mock",
    examDate: T0,
    endsAt: at(2 * HOUR),
    onlineExam: true,
    examDurationMins: 30,
    passMarkPercent: 50,
    showAnswersAfter: true,
    status: "PUBLISHED",
    ...overrides,
  };
}

function makeDb({ event = makeEvent(), bank = [], paper = [], bookings = [] } = {}) {
  let nextId = 1000;
  const state = { event, bank, paper: paper.map((qid, i) => ({ id: nextId++, mockExamId: event.mockExamId, questionId: qid, questionOrder: i + 1 })), sittings: [], answers: [], bookings };
  const bankById = () => new Map(state.bank.map((q) => [q.questionId, q]));
  const withQuestion = (row) => ({ ...row, question: bankById().get(row.questionId) });
  const db = {
    state,
    mockExam: { findUnique: async ({ where }) => (where.mockExamId === state.event.mockExamId ? state.event : null) },
    questionBank: {
      findMany: async ({ where }) =>
        state.bank.filter(
          (q) =>
            q.courseId === where.courseId &&
            q.status === where.status &&
            q.category === where.category &&
            where.questionType.in.includes(q.questionType) &&
            (where.moduleId === undefined || q.moduleId === where.moduleId)
        ),
    },
    mockExamQuestion: {
      findMany: async ({ where }) => state.paper.filter((r) => r.mockExamId === where.mockExamId).sort((a, b) => a.questionOrder - b.questionOrder).map(withQuestion),
      findFirst: async ({ where }) => {
        const row = state.paper.find((r) => r.mockExamId === where.mockExamId && r.questionId === where.questionId);
        return row ? withQuestion(row) : null;
      },
      count: async ({ where }) => state.paper.filter((r) => r.mockExamId === where.mockExamId).length,
      createMany: async ({ data }) => {
        data.forEach((d) => state.paper.push({ id: nextId++, ...d }));
        return { count: data.length };
      },
      deleteMany: async ({ where }) => {
        const before = state.paper.length;
        state.paper = state.paper.filter((r) => !(r.mockExamId === where.mockExamId && (where.questionId === undefined || r.questionId === where.questionId)));
        return { count: before - state.paper.length };
      },
      update: async ({ where, data }) => Object.assign(state.paper.find((r) => r.id === where.id), data),
    },
    mockExamSitting: {
      count: async ({ where }) => state.sittings.filter((s) => state.bookings.find((b) => b.bookingId === s.bookingId)?.mockExamId === where.booking.mockExamId).length,
      findUnique: async ({ where }) => state.sittings.find((s) => s.bookingId === where.bookingId) || null,
      create: async ({ data }) => {
        const row = { id: nextId++, submittedAt: null, score: null, totalMarks: null, percentage: null, ...data };
        state.sittings.push(row);
        return row;
      },
      update: async ({ where, data }) => Object.assign(state.sittings.find((s) => s.id === where.id), data),
    },
    mockExamSittingAnswer: {
      findMany: async ({ where, include }) => state.answers.filter((a) => a.sittingId === where.sittingId).map((a) => (include ? withQuestion(a) : a)),
      upsert: async ({ where, create, update }) => {
        const existing = state.answers.find((a) => a.sittingId === where.sittingId_questionId.sittingId && a.questionId === where.sittingId_questionId.questionId);
        if (existing) return Object.assign(existing, update);
        const row = { id: nextId++, isCorrect: null, ...create };
        state.answers.push(row);
        return row;
      },
      update: async ({ where, data }) => Object.assign(state.answers.find((a) => a.id === where.id), data),
    },
    mockExamBooking: {
      findMany: async ({ where }) =>
        state.bookings
          .filter((b) => b.mockExamId === where.mockExamId && b.status === where.status)
          .map((b) => ({ ...b, sitting: state.sittings.find((s) => s.bookingId === b.bookingId) || null })),
    },
    $transaction: async (cb) => cb(db),
  };
  return db;
}

function makeBooking(overrides = {}) {
  return { bookingId: 1, mockExamId: 5, status: "PAID", source: "WEBSITE", firstName: "Jane", lastName: "Doe", email: "jane@example.com", slotNumber: 1, ...overrides };
}

const loadedFor = (db, booking, { state = "LIVE" } = {}) => ({ kind: "mock_exam", booking, event: db.state.event, state });

/** A paper of three questions, marks 1, 2, 1; correct answers are option 0, 1, 2 */
function threeQuestionDb(eventOverrides = {}) {
  const bank = [
    makeQuestion(1, { correct: 0, marks: 1 }),
    makeQuestion(2, { correct: 1, marks: 2 }),
    makeQuestion(3, { correct: 2, marks: 1, type: "TRUE_FALSE" }),
  ];
  const booking = makeBooking();
  const db = makeDb({ event: makeEvent(eventOverrides), bank, paper: [1, 2, 3], bookings: [booking] });
  return { db, booking, loaded: loadedFor(db, booking) };
}

async function run() {
  console.log("\n" + "=".repeat(80));
  console.log("ONLINE EXAM TESTS");
  console.log("=".repeat(80));

  // ── Time ──────────────────────────────────────────────────────────────────
  await test("the exam is not open before its start, open until its end, then closed", () => {
    const e = makeEvent();
    assert.strictEqual(service.examPhase(e, at(-1)), "NOT_OPEN");
    assert.strictEqual(service.examPhase(e, at(0)), "OPEN");
    assert.strictEqual(service.examPhase(e, at(2 * HOUR)), "OPEN");
    assert.strictEqual(service.examPhase(e, at(2 * HOUR + 1)), "CLOSED");
    assert.strictEqual(service.examEnd(makeEvent({ endsAt: null })).getTime(), T0.getTime() + 3 * HOUR, "default length 3 hours");
  });

  await test("a candidate's deadline is the time allowed after starting, but never past the exam's end", () => {
    const e = makeEvent();
    assert.strictEqual(service.deadlineFor(at(10 * MIN), e).getTime(), at(40 * MIN).getTime());
    assert.strictEqual(service.deadlineFor(at(100 * MIN), e).getTime(), at(2 * HOUR).getTime(), "starting late is cut off at the end");
    assert.strictEqual(service.deadlineFor(at(10 * MIN), makeEvent({ examDurationMins: null })).getTime(), at(2 * HOUR).getTime());
  });

  // ── Marking ───────────────────────────────────────────────────────────────
  await test("marks count over the whole paper, so skipped questions score nothing", () => {
    const paper = [1, 2, 3].map((id, i) => ({ questionId: id, questionOrder: i + 1, question: makeQuestion(id, { correct: id - 1, marks: id === 2 ? 2 : 1 }) }));
    const answers = [
      { id: 1, questionId: 1, selectedOptionId: 10 }, // correct
      { id: 2, questionId: 2, selectedOptionId: 20 }, // wrong (correct is option 1 = 21)
    ];
    const r = service.markSitting(paper, answers);
    assert.strictEqual(r.score, 1);
    assert.strictEqual(r.totalMarks, 4, "all three questions count");
    assert.strictEqual(r.percentage, 25);
    assert.deepStrictEqual(r.marked, [{ id: 1, isCorrect: true }, { id: 2, isCorrect: false }]);
    assert.strictEqual(service.markSitting(paper, []).percentage, 0);
  });

  // ── Building the paper (admin) ────────────────────────────────────────────
  await test("generating a paper picks the asked number of matching questions in a fixed order", async () => {
    const bank = [1, 2, 3, 4, 5, 6].map((id) => makeQuestion(id));
    const db = makeDb({ bank });
    const paper = await service.generatePaper(5, { courseId: 1, count: 4, questionTypes: ["single_choice"] }, db);
    assert.strictEqual(paper.totalQuestions, 4);
    assert.deepStrictEqual(paper.questions.map((q) => q.order), [1, 2, 3, 4]);
    assert.strictEqual(new Set(paper.questions.map((q) => q.questionId)).size, 4, "no question twice");
    assert.ok(paper.questions[0].options.some((o) => o.isCorrect), "the admin sees the correct answers");
    assert.strictEqual(paper.locked, false);
    // regenerating replaces the paper
    const again = await service.generatePaper(5, { courseId: 1, count: 2 }, db);
    assert.strictEqual(again.totalQuestions, 2);
  });

  await test("only gradable, matching questions are eligible, and the choices are checked", async () => {
    const bank = [
      makeQuestion(1),
      makeQuestion(2, { type: "ESSAY" }),
      makeQuestion(3, { moduleId: 2 }),
      makeQuestion(4, { category: "final" }),
      { ...makeQuestion(5), options: [{ optionId: 50, isCorrect: false }, { optionId: 51, isCorrect: false }] }, // no correct answer
      makeQuestion(6, { optionCount: 1 }), // fewer than 2 options
    ];
    const db = makeDb({ bank });
    await expectStatus(service.generatePaper(5, { courseId: 1, count: 3 }, db), 409, "Only 2 questions match");
    const onlyModule2 = await service.generatePaper(5, { courseId: 1, moduleId: 2, count: 1 }, db);
    assert.deepStrictEqual(onlyModule2.questions.map((q) => q.questionId), [3]);
    const final = await service.generatePaper(5, { courseId: 1, category: "final", count: 1 }, db);
    assert.deepStrictEqual(final.questions.map((q) => q.questionId), [4]);

    await expectStatus(service.generatePaper(5, { count: 1 }, db), 400, "course");
    await expectStatus(service.generatePaper(5, { courseId: 1, count: 0 }, db), 400, "between 1 and");
    await expectStatus(service.generatePaper(5, { courseId: 1, count: 1, questionTypes: ["essay"] }, db), 400, "Question types");
    await expectStatus(service.generatePaper(99, { courseId: 1, count: 1 }, db), 404);
  });

  await test("removing a question closes the gap in the order, and a started exam's paper is locked", async () => {
    const { db } = threeQuestionDb();
    const after = await service.removePaperQuestion(5, 2, db);
    assert.deepStrictEqual(after.questions.map((q) => [q.questionId, q.order]), [[1, 1], [3, 2]]);
    await expectStatus(service.removePaperQuestion(5, 99, db), 404, "not on the paper");

    await service.startExam(loadedFor(db, db.state.bookings[0]), db, at(5 * MIN));
    await expectStatus(service.removePaperQuestion(5, 1, db), 409, "already started");
    await expectStatus(service.generatePaper(5, { courseId: 1, count: 1 }, db), 409, "already started");
    assert.strictEqual((await service.getPaper(5, db)).locked, true);
  });

  // ── Starting ──────────────────────────────────────────────────────────────
  await test("starting gives the questions without any correct answer or explanation", async () => {
    const { db, loaded } = threeQuestionDb();
    const started = await service.startExam(loaded, db, at(5 * MIN));
    assert.strictEqual(started.questions.length, 3);
    assert.strictEqual(started.sitting.status, "IN_PROGRESS");
    assert.strictEqual(new Date(started.sitting.deadlineAt).getTime(), at(35 * MIN).getTime());
    assert.strictEqual(started.durationMins, 30);
    const text = JSON.stringify(started);
    assert.ok(!text.includes("isCorrect"), "no correct flags");
    assert.ok(!text.includes("explanation") && !text.includes("Why option"), "no explanations");
    assert.deepStrictEqual(started.answers, {});
  });

  await test("starting again carries on: same clock, saved answers kept", async () => {
    const { db, loaded } = threeQuestionDb();
    const first = await service.startExam(loaded, db, at(5 * MIN));
    await service.saveAnswer(loaded, { questionId: 1, selectedOptionId: 10 }, db, at(6 * MIN));
    const again = await service.startExam(loaded, db, at(10 * MIN));
    assert.strictEqual(new Date(again.sitting.deadlineAt).getTime(), new Date(first.sitting.deadlineAt).getTime(), "the clock is not reset");
    assert.deepStrictEqual(again.answers, { 1: 10 });
    assert.strictEqual(db.state.sittings.length, 1, "one sitting per booking");
  });

  await test("it cannot be started before it opens, after it closes, without a paper, or on a dead link", async () => {
    const { db, loaded } = threeQuestionDb();
    await expectStatus(service.startExam(loaded, db, at(-5 * MIN)), 409, "not opened");
    await expectStatus(service.startExam(loaded, db, at(2 * HOUR + MIN)), 409, "closed");
    await expectStatus(service.startExam({ ...loaded, state: "DEACTIVATED" }, db, at(5 * MIN)), 409, "not active");
    await expectStatus(service.startExam({ ...loaded, state: "ENDED" }, db, at(5 * MIN)), 409, "not active");

    const empty = makeDb({ bank: [], paper: [], bookings: [makeBooking()] });
    await expectStatus(service.startExam(loadedFor(empty, empty.state.bookings[0]), empty, at(5 * MIN)), 409, "not ready");

    const workshopLike = { ...loaded, kind: "workshop" };
    await expectStatus(service.startExam(workshopLike, db, at(5 * MIN)), 409, "not for an online exam");
    const notOnline = makeDb({ event: makeEvent({ onlineExam: false }), bookings: [makeBooking()] });
    await expectStatus(service.startExam(loadedFor(notOnline, notOnline.state.bookings[0]), notOnline, at(5 * MIN)), 409, "not for an online exam");
  });

  await test("starting late still ends at the exam's end", async () => {
    const { db, loaded } = threeQuestionDb();
    const started = await service.startExam(loaded, db, at(110 * MIN));
    assert.strictEqual(new Date(started.sitting.deadlineAt).getTime(), at(2 * HOUR).getTime());
  });

  // ── Answering ─────────────────────────────────────────────────────────────
  await test("answers are saved, changed and cleared; foreign questions and options are refused", async () => {
    const { db, loaded } = threeQuestionDb();
    await expectStatus(service.saveAnswer(loaded, { questionId: 1, selectedOptionId: 10 }, db, at(MIN)), 409, "Start the exam first");
    await service.startExam(loaded, db, at(5 * MIN));

    await service.saveAnswer(loaded, { questionId: 1, selectedOptionId: 11 }, db, at(6 * MIN));
    await service.saveAnswer(loaded, { questionId: 1, selectedOptionId: 10 }, db, at(7 * MIN));
    assert.strictEqual(db.state.answers.length, 1, "changing an answer updates it");
    assert.strictEqual(db.state.answers[0].selectedOptionId, 10);
    await service.saveAnswer(loaded, { questionId: 1, selectedOptionId: null }, db, at(8 * MIN));
    assert.strictEqual(db.state.answers[0].selectedOptionId, null, "an answer can be cleared");

    await expectStatus(service.saveAnswer(loaded, { questionId: 99, selectedOptionId: 10 }, db, at(9 * MIN)), 400, "not on this exam");
    await expectStatus(service.saveAnswer(loaded, { questionId: 1, selectedOptionId: 20 }, db, at(9 * MIN)), 400, "not an option");
  });

  await test("nothing can be saved after the deadline, and the sitting is marked as of the deadline", async () => {
    const { db, loaded } = threeQuestionDb();
    await service.startExam(loaded, db, at(5 * MIN));
    await service.saveAnswer(loaded, { questionId: 1, selectedOptionId: 10 }, db, at(20 * MIN));
    await expectStatus(service.saveAnswer(loaded, { questionId: 2, selectedOptionId: 21 }, db, at(36 * MIN)), 409, "already been submitted");
    const sitting = db.state.sittings[0];
    assert.strictEqual(new Date(sitting.submittedAt).getTime(), at(35 * MIN).getTime(), "ended at the deadline, not when it was noticed");
    assert.strictEqual(sitting.score, 1);
    assert.strictEqual(db.state.answers.find((a) => a.questionId === 2), undefined, "the late answer was not stored");
  });

  // ── Handing in ────────────────────────────────────────────────────────────
  await test("handing in marks the exam and gives the result with the review", async () => {
    const { db, loaded } = threeQuestionDb();
    await service.startExam(loaded, db, at(5 * MIN));
    await service.saveAnswer(loaded, { questionId: 1, selectedOptionId: 10 }, db, at(6 * MIN)); // correct (1 mark)
    await service.saveAnswer(loaded, { questionId: 2, selectedOptionId: 20 }, db, at(7 * MIN)); // wrong
    // question 3 skipped
    const emails = [];
    const result = await service.submitExam(loaded, db, at(20 * MIN), { onSubmitted: (info) => emails.push(info) });

    assert.strictEqual(result.score, 1);
    assert.strictEqual(result.totalMarks, 4);
    assert.strictEqual(result.percentage, 25);
    assert.strictEqual(result.passed, false, "pass mark is 50%");
    assert.deepStrictEqual(result.review.summary, { total: 3, correct: 1, incorrect: 1, unanswered: 1 });
    const q2 = result.review.questions.find((q) => q.question_id === 2);
    assert.strictEqual(q2.status, "incorrect");
    assert.ok(q2.options.find((o) => o.is_correct).explanation, "explanations are given");
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(emails.length, 1, "the result is emailed");
    assert.strictEqual(emails[0].result.percentage, 25);
  });

  await test("the review is left out when the exam does not show answers, and pass is decided by the pass mark", async () => {
    const { db, loaded } = threeQuestionDb({ showAnswersAfter: false, passMarkPercent: 20 });
    await service.startExam(loaded, db, at(5 * MIN));
    await service.saveAnswer(loaded, { questionId: 1, selectedOptionId: 10 }, db, at(6 * MIN));
    const result = await service.submitExam(loaded, db, at(20 * MIN));
    assert.strictEqual(result.review, null);
    assert.strictEqual(result.passed, true);
    const noPassMark = threeQuestionDb({ passMarkPercent: null });
    await service.startExam(noPassMark.loaded, noPassMark.db, at(5 * MIN));
    assert.strictEqual((await service.submitExam(noPassMark.loaded, noPassMark.db, at(6 * MIN))).passed, null);
  });

  await test("handing in twice changes nothing and does not email again", async () => {
    const { db, loaded } = threeQuestionDb();
    await service.startExam(loaded, db, at(5 * MIN));
    await service.saveAnswer(loaded, { questionId: 1, selectedOptionId: 10 }, db, at(6 * MIN));
    const emails = [];
    const first = await service.submitExam(loaded, db, at(20 * MIN), { onSubmitted: (i) => emails.push(i) });
    const second = await service.submitExam(loaded, db, at(25 * MIN), { onSubmitted: (i) => emails.push(i) });
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(second.score, first.score);
    assert.strictEqual(emails.length, 1);
    await expectStatus(service.startExam(loaded, db, at(26 * MIN)), 409, "already submitted");
    await expectStatus(service.saveAnswer(loaded, { questionId: 2, selectedOptionId: 21 }, db, at(26 * MIN)), 409, "already been submitted");
  });

  await test("handing in after the deadline marks only what was saved in time", async () => {
    const { db, loaded } = threeQuestionDb();
    await service.startExam(loaded, db, at(5 * MIN));
    await service.saveAnswer(loaded, { questionId: 1, selectedOptionId: 10 }, db, at(30 * MIN));
    const result = await service.submitExam(loaded, db, at(50 * MIN));
    assert.strictEqual(new Date(result.submittedAt).getTime(), at(35 * MIN).getTime());
    assert.strictEqual(result.score, 1);
    await expectStatus(service.submitExam({ ...loaded, state: "ENDED" }, db, at(51 * MIN)), 409, "not active");
  });

  await test("the result is available only after handing in", async () => {
    const { db, loaded } = threeQuestionDb();
    await expectStatus(service.getResult(loaded, db, at(5 * MIN)), 409, "no result yet");
    await service.startExam(loaded, db, at(5 * MIN));
    await expectStatus(service.getResult(loaded, db, at(6 * MIN)), 409, "not been submitted");
    await service.submitExam(loaded, db, at(7 * MIN));
    assert.strictEqual((await service.getResult(loaded, db, at(8 * MIN))).status, "SUBMITTED");
    await expectStatus(service.getResult({ ...loaded, state: "DEACTIVATED" }, db, at(8 * MIN)), 409, "not active");
  });

  // ── What the guest's page shows ───────────────────────────────────────────
  await test("the page knows the exam's timing, the paper size and the candidate's progress", async () => {
    const { db, loaded } = threeQuestionDb();
    let info = await service.describeForPass(loaded, db, at(-10 * MIN));
    assert.strictEqual(info.phase, "NOT_OPEN");
    assert.strictEqual(info.totalQuestions, 3);
    assert.strictEqual(info.sitting, null);
    assert.strictEqual(info.durationMins, 30);

    await service.startExam(loaded, db, at(5 * MIN));
    info = await service.describeForPass(loaded, db, at(10 * MIN));
    assert.strictEqual(info.phase, "OPEN");
    assert.strictEqual(info.sitting.status, "IN_PROGRESS");

    // Time runs out while nobody is looking: the next look marks it
    info = await service.describeForPass(loaded, db, at(60 * MIN));
    assert.strictEqual(info.sitting.status, "SUBMITTED");
    assert.strictEqual(info.sitting.passed, false);

    const workshop = { ...loaded, kind: "workshop" };
    assert.strictEqual(await service.describeForPass(workshop, db, at(0)), null);
  });

  // ── Results (admin) ───────────────────────────────────────────────────────
  await test("the admin sees every candidate: not started, in progress, submitted", async () => {
    const bank = [makeQuestion(1), makeQuestion(2, { correct: 1 })];
    const b1 = makeBooking({ bookingId: 1, slotNumber: 1, firstName: "Ann" });
    const b2 = makeBooking({ bookingId: 2, slotNumber: 2, firstName: "Ben", source: "LMS" });
    const b3 = makeBooking({ bookingId: 3, slotNumber: 3, firstName: "Cy" });
    const db = makeDb({ bank, paper: [1, 2], bookings: [b1, b2, b3] });

    const l1 = loadedFor(db, b1);
    await service.startExam(l1, db, at(5 * MIN));
    await service.saveAnswer(l1, { questionId: 1, selectedOptionId: 10 }, db, at(6 * MIN));
    await service.saveAnswer(l1, { questionId: 2, selectedOptionId: 21 }, db, at(7 * MIN));
    await service.submitExam(l1, db, at(10 * MIN)); // 100%
    await service.startExam(loadedFor(db, b2), db, at(5 * MIN)); // still going

    const out = await service.listResults(5, db, at(20 * MIN));
    assert.deepStrictEqual(out.results.map((r) => [r.firstName, r.status]), [["Ann", "SUBMITTED"], ["Ben", "IN_PROGRESS"], ["Cy", "NOT_STARTED"]]);
    assert.strictEqual(out.results[0].percentage, 100);
    assert.strictEqual(out.results[0].passed, true);
    assert.deepStrictEqual(out.summary, { candidates: 3, notStarted: 1, inProgress: 1, submitted: 1, passed: 1, averagePercentage: 100 });

    // Later, Ben's time has run out: listing marks him
    const later = await service.listResults(5, db, at(2 * HOUR));
    assert.strictEqual(later.results[1].status, "SUBMITTED");
    assert.strictEqual(later.results[1].percentage, 0);
    assert.strictEqual(later.summary.submitted, 2);
  });

  console.log("\n" + "=".repeat(80));
  console.log(`ONLINE EXAM TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");

  if (failed > 0) process.exit(1);
  process.exit(0);
}

run().catch((error) => {
  console.error("Test runner crashed:", error);
  process.exit(1);
});
