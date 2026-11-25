const XLSX = require("xlsx");
const assert = require("assert");
const { parseQuestionFile, TEMPLATE_COLUMNS } = require("../src/services/bulkQuestionParser.service");
const { validateQuestionItem } = require("../src/services/bulkQuestionValidation.service");

async function runTests() {
  console.log("=== Running Bulk Question Template & Parser Tests ===");

  // 1. Verify TEMPLATE_COLUMNS includes all option explanations
  console.log("1. Checking TEMPLATE_COLUMNS...");
  assert.ok(TEMPLATE_COLUMNS.includes("option_1_explanation"), "Missing option_1_explanation");
  assert.ok(TEMPLATE_COLUMNS.includes("option_5_explanation"), "Missing option_5_explanation");
  assert.ok(TEMPLATE_COLUMNS.includes("option_6_explanation"), "Missing option_6_explanation");
  assert.ok(TEMPLATE_COLUMNS.includes("explanation"), "Missing overall explanation");

  // 2. Test Parsing Excel buffer with Single Choice, MCQ, and True/False rows
  console.log("2. Testing Excel Parsing & Validation with Single Choice, MCQ, and True/False...");
  const rows = [
    // Header placeholder
    Object.fromEntries(TEMPLATE_COLUMNS.map((c) => [c, ""])),
    // Row 1: Single Choice question with TRUE/FALSE
    {
      question_type: "single_choice",
      category: "modular",
      module_name: "Module 1",
      question_text: "What is 15% of 200?",
      marks: 1,
      difficulty: "medium",
      option_1_text: "Ramipril",
      option_1_is_correct: "TRUE",
      option_1_explanation: "Correct per the answer key",
      option_2_text: "Amlodipine",
      option_2_is_correct: "FALSE",
      option_2_explanation: "Incorrect for T2DM first-line",
      option_3_text: "Indapamide",
      option_3_is_correct: "FALSE",
      option_3_explanation: "Step 3 therapy",
      option_4_text: "Bisoprolol",
      option_4_is_correct: "FALSE",
      option_4_explanation: "Not first line",
      option_5_text: "Doxazosin",
      option_5_is_correct: "FALSE",
      option_5_explanation: "Step 4 resistant",
      explanation: "15% of 200 is 30.",
    },
    // Row 2: MCQ question with multiple TRUE
    {
      question_type: "mcq",
      category: "modular",
      module_name: "Respiratory",
      question_text: "Which of these are prime numbers?",
      marks: 2,
      difficulty: "hard",
      option_1_text: "PEF 33-50%",
      option_1_is_correct: "TRUE",
      option_1_explanation: "Severe criteria",
      option_2_text: "RR >= 25",
      option_2_is_correct: "TRUE",
      option_2_explanation: "Tachypnea",
      option_3_text: "HR >= 110",
      option_3_is_correct: "TRUE",
      option_3_explanation: "Tachycardia",
      option_4_text: "Silent chest",
      option_4_is_correct: "FALSE",
      option_4_explanation: "Life-threatening marker",
      explanation: "A prime has exactly two divisors.",
    },
    // Row 3: True/False question
    {
      question_type: "true_false",
      category: "modular",
      module_name: "Endocrinology",
      question_text: "The Earth orbits the Sun in 24 hours.",
      marks: 1,
      difficulty: "easy",
      option_1_text: "True",
      option_1_is_correct: "FALSE",
      option_1_explanation: "Incorrect. Only review if <45 and stop if <30.",
      option_2_text: "False",
      option_2_is_correct: "TRUE",
      option_2_explanation: "Correct. One orbit takes about 365 days.",
      explanation: "A day is one rotation; a year is one orbit.",
    },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows, { header: TEMPLATE_COLUMNS }), "Questions");
  const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });

  const parseResult = await parseQuestionFile(buffer, 1);
  assert.strictEqual(parseResult.totalRows, 3, "Expected 3 parsed rows");
  
  // Verify Single Choice item
  const singleChoiceItem = parseResult.items[0];
  assert.strictEqual(singleChoiceItem.question_type, "single_choice");
  assert.strictEqual(singleChoiceItem.options.length, 5);
  assert.strictEqual(singleChoiceItem.options[0].is_correct, true);
  assert.strictEqual(singleChoiceItem.options[0].explanation, "Correct per the answer key");
  assert.strictEqual(singleChoiceItem.options[1].is_correct, false);
  assert.strictEqual(singleChoiceItem.options[1].explanation, "Incorrect for T2DM first-line");
  assert.strictEqual(singleChoiceItem.explanation, "15% of 200 is 30.");

  // Verify MCQ item
  const mcqItem = parseResult.items[1];
  assert.strictEqual(mcqItem.question_type, "mcq");
  assert.strictEqual(mcqItem.options.length, 4);
  assert.strictEqual(mcqItem.options[0].is_correct, true);
  assert.strictEqual(mcqItem.options[3].is_correct, false);
  assert.strictEqual(mcqItem.options[3].explanation, "Life-threatening marker");

  // Verify True/False item
  const tfItem = parseResult.items[2];
  assert.strictEqual(tfItem.question_type, "true_false");
  assert.strictEqual(tfItem.options.length, 2);
  assert.strictEqual(tfItem.options[0].is_correct, false);
  assert.strictEqual(tfItem.options[1].is_correct, true);

  // 3. Test Validation rules
  console.log("3. Testing Single Choice validation with multiple correct answers (should fail)...");
  const invalidSba = await validateQuestionItem({
    question_type: "single_choice",
    category: "modular",
    module_name: "Module 1",
    question_text: "Sample Single Choice with 2 true answers",
    marks: 1,
    options: [
      { option_text: "Option A", is_correct: true, explanation: "Exp 1" },
      { option_text: "Option B", is_correct: true, explanation: "Exp 2" },
    ],
  }, 1);
  assert.ok(
    invalidSba.validation_errors.some((e) => e.includes("exactly 1 correct option")),
    "Should reject Single Choice with >1 correct options"
  );

  console.log("4. Testing MCQ validation with 0 correct answers (should fail)...");
  const invalidMcq = await validateQuestionItem({
    question_type: "mcq",
    category: "modular",
    module_name: "Respiratory",
    question_text: "Sample MCQ with 0 true answers",
    marks: 1,
    options: [
      { option_text: "Option A", is_correct: false },
      { option_text: "Option B", is_correct: false },
    ],
  }, 1);
  assert.ok(
    invalidMcq.validation_errors.some((e) => e.includes("At least 1 correct answer")),
    "Should reject MCQ with 0 correct options"
  );

  console.log("5. Testing True/False fallback when options omitted...");
  const tfFallback = await validateQuestionItem({
    question_type: "true_false",
    category: "final",
    question_text: "Does water boil at 100°C at sea level?",
    marks: 1,
    model_answer: "True",
    explanation: "Water boils at 100°C at sea level.",
  }, 1);
  assert.strictEqual(tfFallback.options.length, 2);
  assert.strictEqual(tfFallback.options[0].option_text, "True");
  assert.strictEqual(tfFallback.options[0].is_correct, true);
  assert.strictEqual(tfFallback.options[1].option_text, "False");
  assert.strictEqual(tfFallback.options[1].is_correct, false);

  console.log("6. Testing createQuestionRecord with option explanations...");
  const prisma = require("../src/config/db");
  const { createQuestionRecord } = require("../src/services/questionCreation.service");

  // Find or create course
  let course = await prisma.course.findFirst();
  if (course) {
    const createdQ = await createQuestionRecord(prisma, {
      course_id: course.courseId,
      category: "modular",
      question_type: "single_choice",
      question_text: "Automated test question with option explanations " + Date.now(),
      marks: 1,
      created_by: 1,
      explanation: "Overall question rationale.",
      options: [
        { option_text: "Choice 1", is_correct: true, explanation: "Rationale for choice 1" },
        { option_text: "Choice 2", is_correct: false, explanation: "Rationale for choice 2" },
      ],
    });

    assert.strictEqual(createdQ.explanation, "Overall question rationale.");
    assert.strictEqual(createdQ.options.length, 2);
    assert.strictEqual(createdQ.options[0].explanation, "Rationale for choice 1");
    assert.strictEqual(createdQ.options[1].explanation, "Rationale for choice 2");

    // Clean up created test question
    await prisma.questionOption.deleteMany({ where: { questionId: createdQ.questionId } });
    await prisma.questionBank.delete({ where: { questionId: createdQ.questionId } });
  }

  console.log(" All bulk question template, parser, validation, and database tests passed successfully!");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
