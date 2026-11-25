/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Reviewing a submitted mock exam / practice paper: every question with the
 * student's answer, the correct answer and the explanations; who may see it;
 * and the list of a student's attempts.
 *
 * This suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon: the database is a fake
 * object passed to the service.
 *
 * Run: node tests/attempt_review.test.js
 */

const assert = require("assert");

// Prevent src/config/db.js from instantiating pg.Pool or connecting anywhere
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = { id: dbModulePath, filename: dbModulePath, loaded: true, exports: {} };

const reviewService = require("../src/services/attemptReview.service");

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

// ── Sample data ─────────────────────────────────────────────────────────────

function makeQuestion(id, overrides = {}) {
  return {
    questionId: id,
    questionText: `Question ${id}?`,
    questionType: "SINGLE_CHOICE",
    marks: 1,
    explanation: `Overall explanation ${id}`,
    options: [
      { optionId: id * 10 + 1, optionText: "Right", isCorrect: true, explanation: "Correct. Because." },
      { optionId: id * 10 + 2, optionText: "Wrong", isCorrect: false, explanation: "Incorrect. Not this." },
      { optionId: id * 10 + 3, optionText: "Also wrong", isCorrect: false, explanation: null },
    ],
    ...overrides,
  };
}

/** An exam of three questions shown as 3, 1, 2 (to prove the order is the stored one) */
function makeAttempt(overrides = {}) {
  const q1 = makeQuestion(1);
  const q2 = makeQuestion(2);
  const q3 = makeQuestion(3);
  return {
    id: 50,
    attemptNumber: 2,
    status: "submitted",
    score: 1,
    totalMarks: 2,
    percentage: 50,
    submittedAt: new Date("2026-10-20T10:00:00Z"),
    mockExam: {
      id: 9,
      studentId: 7,
      examSource: "lesson",
      totalQuestions: 3,
      course: { courseName: "Practical Training" },
      module: { moduleName: "Rheumatology" },
      questions: [
        { questionId: 1, questionOrder: 2, question: q1 },
        { questionId: 3, questionOrder: 1, question: q3 },
        { questionId: 2, questionOrder: 3, question: q2 },
      ],
    },
    answers: [
      { id: 1, questionId: 3, selectedOptionId: 31, answerText: null, isCorrect: true, question: q3 },
      { id: 2, questionId: 1, selectedOptionId: 12, answerText: null, isCorrect: false, question: q1 },
    ],
    ...overrides,
  };
}

function fakeDb({ attempt = makeAttempt(), attempts = [], students = {} } = {}) {
  const calls = { createMany: [], findMany: [] };
  return {
    calls,
    student: { findUnique: async ({ where }) => (students[where.userId] ? { studentId: students[where.userId] } : null) },
    studentMockExamAttempt: {
      findUnique: async ({ where }) => (attempt && attempt.id === where.id ? attempt : null),
      findMany: async (args) => {
        calls.findMany.push(args);
        return attempts;
      },
    },
    studentMockExamQuestion: {
      createMany: async (args) => {
        calls.createMany.push(args);
        return { count: args.data.length };
      },
    },
  };
}

const OWNER = { userId: 70, role: "STUDENT", studentId: 7 };

async function run() {
  console.log("\n" + "=".repeat(80));
  console.log("ATTEMPT REVIEW TESTS");
  console.log("=".repeat(80));

  // ── The review itself ─────────────────────────────────────────────────────
  await test("lists every question in the order shown, with answered, wrong and skipped ones", () => {
    const review = reviewService.buildReview(makeAttempt());
    assert.deepStrictEqual(review.questions.map((q) => q.question_id), [3, 1, 2]);
    assert.deepStrictEqual(review.questions.map((q) => q.status), ["correct", "incorrect", "unanswered"]);
    assert.deepStrictEqual(review.summary, { total: 3, correct: 1, incorrect: 1, unanswered: 1 });
    assert.strictEqual(review.includes_unanswered, true);
    assert.strictEqual(review.course_name, "Practical Training");
    assert.strictEqual(review.module_name, "Rheumatology");
  });

  await test("marks the correct option and the student's choice, with each option's explanation", () => {
    const wrong = reviewService.buildReview(makeAttempt()).questions[1]; // question 1, answered with option 12
    assert.strictEqual(wrong.selected_option_id, 12);
    const byId = Object.fromEntries(wrong.options.map((o) => [o.option_id, o]));
    assert.strictEqual(byId[11].is_correct, true);
    assert.strictEqual(byId[11].is_selected, false);
    assert.strictEqual(byId[11].explanation, "Correct. Because.");
    assert.strictEqual(byId[12].is_correct, false);
    assert.strictEqual(byId[12].is_selected, true);
    assert.strictEqual(byId[12].explanation, "Incorrect. Not this.");
    assert.strictEqual(byId[13].explanation, null, "an option without an explanation stays null");
    assert.strictEqual(wrong.explanation, "Overall explanation 1");
  });

  await test("a skipped question still shows its correct answer and explanations", () => {
    const skipped = reviewService.buildReview(makeAttempt()).questions[2];
    assert.strictEqual(skipped.status, "unanswered");
    assert.strictEqual(skipped.selected_option_id, null);
    assert.ok(skipped.options.some((o) => o.is_correct));
    assert.ok(skipped.options.every((o) => !o.is_selected));
  });

  await test("a typed answer is reported with its own result", () => {
    const q = makeQuestion(4, { questionType: "SHORT_ANSWER", options: [{ optionId: 41, optionText: "Methotrexate", isCorrect: true, explanation: null }] });
    const attempt = makeAttempt({
      mockExam: { ...makeAttempt().mockExam, questions: [{ questionId: 4, questionOrder: 1, question: q }] },
      answers: [{ id: 1, questionId: 4, selectedOptionId: null, answerText: "  methotrexate  ", isCorrect: true, question: q }],
    });
    const review = reviewService.buildReview(attempt);
    assert.strictEqual(review.questions[0].question_type, "short_answer");
    assert.strictEqual(review.questions[0].status, "correct");
    assert.strictEqual(review.questions[0].answer_text.trim(), "methotrexate");
  });

  await test("attempts from before questions were stored list only what was answered", () => {
    const attempt = makeAttempt();
    attempt.mockExam = { ...attempt.mockExam, questions: [] };
    const review = reviewService.buildReview(attempt);
    assert.strictEqual(review.includes_unanswered, false);
    assert.deepStrictEqual(review.questions.map((q) => q.question_id), [3, 1]);
    assert.strictEqual(review.summary.unanswered, 0);
  });

  // ── Who may see it ────────────────────────────────────────────────────────
  await test("the owner and an admin can read the review", async () => {
    const db = fakeDb();
    const mine = await reviewService.getReview(50, OWNER, db);
    assert.strictEqual(mine.attempt_id, 50);
    const admin = await reviewService.getReview(50, { userId: 1, role: "ADMIN" }, db);
    assert.strictEqual(admin.summary.total, 3);
  });

  await test("another student cannot read it, and nobody without a login", async () => {
    const db = fakeDb();
    await expectStatus(reviewService.getReview(50, { userId: 80, role: "STUDENT", studentId: 8 }, db), 403, "own attempts");
    await expectStatus(reviewService.getReview(50, { userId: 5, role: "INSTRUCTOR" }, db), 403);
    await expectStatus(reviewService.getReview(50, undefined, db), 401);
  });

  await test("the owner is also recognised from the user id when the token has no student id", async () => {
    const db = fakeDb({ students: { 70: 7 } });
    const review = await reviewService.getReview(50, { userId: 70, role: "STUDENT" }, db);
    assert.strictEqual(review.attempt_id, 50);
    await expectStatus(reviewService.getReview(50, { userId: 71, role: "STUDENT" }, fakeDb({ students: { 71: 8 } })), 403);
  });

  await test("the answers are not given away before the attempt is submitted", async () => {
    const db = fakeDb({ attempt: makeAttempt({ status: "in_progress" }) });
    await expectStatus(reviewService.getReview(50, OWNER, db), 409, "submitted");
  });

  await test("unknown or invalid attempts are refused", async () => {
    const db = fakeDb();
    await expectStatus(reviewService.getReview(999, OWNER, db), 404);
    await expectStatus(reviewService.getReview(NaN, OWNER, db), 422);
  });

  // ── The list of attempts ──────────────────────────────────────────────────
  await test("a student's attempts are listed for them and for an admin only", async () => {
    const rows = [
      { id: 50, attemptNumber: 2, submittedAt: new Date("2026-10-20T10:00:00Z"), score: 8, totalMarks: 10, percentage: 80, mockExam: { examSource: "lesson", totalQuestions: 10, course: { courseName: "Practical" }, module: { moduleName: "Rheum" } } },
    ];
    const db = fakeDb({ attempts: rows });
    const list = await reviewService.listAttempts(7, OWNER, { limit: 500 }, db);
    assert.deepStrictEqual(list[0], {
      attempt_id: 50,
      attempt_number: 2,
      exam_source: "lesson",
      course_name: "Practical",
      module_name: "Rheum",
      total_questions: 10,
      submitted_at: rows[0].submittedAt,
      score: 8,
      total_marks: 10,
      percentage: 80,
    });
    assert.strictEqual(db.calls.findMany[0].take, 100, "the limit is capped");
    assert.deepStrictEqual(db.calls.findMany[0].where, { status: "submitted", mockExam: { studentId: 7 } });
    await expectStatus(reviewService.listAttempts(7, { userId: 80, role: "STUDENT", studentId: 8 }, {}, db), 403);
    assert.strictEqual((await reviewService.listAttempts(7, { userId: 1, role: "ADMIN" }, {}, db)).length, 1);
    await expectStatus(reviewService.listAttempts("x", OWNER, {}, db), 422);
  });

  // ── Remembering the questions ─────────────────────────────────────────────
  await test("the questions of a new exam are stored in the order they are shown", async () => {
    const db = fakeDb();
    const count = await reviewService.saveAttemptQuestions(9, [{ questionId: 30 }, { questionId: 10 }, { questionId: 20 }], db);
    assert.strictEqual(count, 3);
    assert.deepStrictEqual(db.calls.createMany[0].data, [
      { mockExamId: 9, questionId: 30, questionOrder: 1 },
      { mockExamId: 9, questionId: 10, questionOrder: 2 },
      { mockExamId: 9, questionId: 20, questionOrder: 3 },
    ]);
    assert.strictEqual(await reviewService.saveAttemptQuestions(9, [], db), 0);
    assert.strictEqual(db.calls.createMany.length, 1, "nothing is written for an empty list");
  });

  console.log("\n" + "=".repeat(80));
  console.log(`ATTEMPT REVIEW TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");

  if (failed > 0) process.exit(1);
  process.exit(0);
}

run().catch((error) => {
  console.error("Test runner crashed:", error);
  process.exit(1);
});
