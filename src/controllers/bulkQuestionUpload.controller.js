const XLSX = require("xlsx");
const prisma = require("../config/db");
const { parseQuestionFile, TEMPLATE_COLUMNS } = require("../services/bulkQuestionParser.service");
const { validateQuestionItem } = require("../services/bulkQuestionValidation.service");
const { createQuestionRecord } = require("../services/questionCreation.service");

function itemResponse(item) {
  const errors = Array.isArray(item.validationErrors) ? item.validationErrors : [];
  const warnings = Array.isArray(item.validationWarnings) ? item.validationWarnings : [];
  return { item_id: item.itemId, row_number: item.rowNumber, course_id: item.batch?.courseId || null, question_type: item.questionType, category: item.category, module_id: item.moduleId, module_name: item.moduleName, question_text: item.questionText, marks: item.marks, difficulty: item.difficulty, options: item.optionsJson, model_answer: item.modelAnswer, explanation: item.explanation, validation_errors: errors, validation_warnings: warnings, is_valid: errors.length === 0, is_included: item.isIncluded };
}

async function uploadBulkQuestions(req, res) {
  const courseId = Number(req.params.course_id);
  if (!Number.isInteger(courseId) || courseId < 1) return res.status(422).json({ success: false, data: null, message: "A valid course_id is required" });
  try {
    const parsed = await parseQuestionFile(req.file.buffer, courseId);
    if (parsed.totalRows === 0) return res.status(422).json({ success: false, data: null, message: "The uploaded file contains no parseable question rows" });
    const invalidRows = parsed.totalRows - parsed.validRows;
    const batch = await prisma.$transaction(async (tx) => {
      const createdBatch = await tx.questionBulkUploadBatch.create({ data: { courseId, uploadedBy: Number(req.user?.user_id) || 1, status: "draft", totalRows: parsed.totalRows, validRows: parsed.validRows, invalidRows } });
      for (const item of parsed.items) {
        await tx.questionBulkUploadItem.create({ data: { batchId: createdBatch.batchId, rowNumber: item.row_number, questionType: item.question_type, category: item.category, moduleId: item.module_id, moduleName: item.module_name, questionText: item.question_text, marks: item.marks, difficulty: item.difficulty, optionsJson: item.options, modelAnswer: item.model_answer, explanation: item.explanation, validationErrors: item.validation_errors, validationWarnings: item.validation_warnings } });
      }
      return createdBatch;
    });
    return res.status(201).json({ success: true, data: { batch_id: batch.batchId, total_rows: parsed.totalRows, valid_rows: parsed.validRows, invalid_rows: invalidRows } });
  } catch (error) {
    console.error("uploadBulkQuestions error:", error);
    return res.status(500).json({ success: false, data: null, message: "Failed to parse and stage question upload" });
  }
}

async function getBulkUploadItems(req, res) {
  const batchId = Number(req.params.batch_id);
  const items = await prisma.questionBulkUploadItem.findMany({ where: { batchId }, include: { batch: true }, orderBy: { rowNumber: "asc" } });
  if (items.length === 0) return res.status(404).json({ success: false, data: null, message: "Bulk upload batch not found or empty" });
  if (req.query.all === "true") return res.json({ success: true, data: { items: items.map(itemResponse), total_items: items.length } });
  const currentIndex = Math.max(0, Math.min(Number(req.query.index) || 0, items.length - 1));
  return res.json({ success: true, data: { item: itemResponse(items[currentIndex]), current_index: currentIndex, total_items: items.length } });
}

async function updateBulkUploadItem(req, res) {
  const itemId = Number(req.params.item_id);
  const item = await prisma.questionBulkUploadItem.findUnique({ where: { itemId }, include: { batch: true } });
  if (!item) return res.status(404).json({ success: false, data: null, message: "Bulk upload item not found" });
  if (item.batch.status !== "draft") return res.status(409).json({ success: false, data: null, message: "Published batches cannot be edited" });
  const validated = await validateQuestionItem(req.body || {}, item.batch.courseId);
  const updated = await prisma.questionBulkUploadItem.update({ where: { itemId }, data: { questionType: validated.question_type, category: validated.category, moduleId: validated.module_id, moduleName: validated.module_name, questionText: validated.question_text, marks: validated.marks, difficulty: validated.difficulty, optionsJson: validated.options, modelAnswer: validated.model_answer, explanation: validated.explanation, validationErrors: validated.validation_errors, validationWarnings: validated.validation_warnings }, include: { batch: true } });
  await refreshBatchCounts(item.batchId);
  return res.json({ success: true, data: itemResponse(updated) });
}

async function excludeBulkUploadItem(req, res) {
  const itemId = Number(req.params.item_id);
  const item = await prisma.questionBulkUploadItem.findUnique({ where: { itemId }, include: { batch: true } });
  if (!item) return res.status(404).json({ success: false, data: null, message: "Bulk upload item not found" });
  if (item.batch.status !== "draft") return res.status(409).json({ success: false, data: null, message: "Published batches cannot be changed" });
  const updated = await prisma.questionBulkUploadItem.update({ where: { itemId }, data: { isIncluded: Boolean(req.body?.is_included) }, include: { batch: true } });
  return res.json({ success: true, data: itemResponse(updated) });
}

async function publishBulkUpload(req, res) {
  const batchId = Number(req.params.batch_id);
  const batch = await prisma.questionBulkUploadBatch.findUnique({ where: { batchId }, include: { items: { where: { isIncluded: true }, orderBy: { rowNumber: "asc" } } } });
  if (!batch) return res.status(404).json({ success: false, data: null, message: "Bulk upload batch not found" });
  if (batch.status !== "draft") return res.status(409).json({ success: false, data: null, message: "This batch has already been published" });
  const invalidRows = batch.items.filter((item) => Array.isArray(item.validationErrors) && item.validationErrors.length > 0).map((item) => item.rowNumber);
  if (invalidRows.length) return res.status(422).json({ success: false, data: { row_numbers: invalidRows }, message: `${invalidRows.length} included question(s) still need fixes` });
  try {
    await prisma.$transaction(async (tx) => {
      for (const item of batch.items) {
        await createQuestionRecord(tx, {
          course_id: batch.courseId,
          module_id: item.moduleId,
          category: item.category,
          question_type: item.questionType,
          question_text: item.questionText,
          marks: item.marks,
          created_by: Number(req.user?.user_id) || 1,
          explanation: item.explanation,
          options: item.optionsJson,
        });
      }
      await tx.questionBulkUploadBatch.update({ where: { batchId }, data: { status: "published", publishedAt: new Date() } });
    });
    return res.json({ success: true, data: { published_count: batch.items.length, course_id: batch.courseId } });
  } catch (error) {
    console.error("publishBulkUpload error:", error);
    return res.status(500).json({ success: false, data: null, message: "Failed to publish bulk upload" });
  }
}

async function deleteBulkUpload(req, res) {
  const batchId = Number(req.params.batch_id);
  const batch = await prisma.questionBulkUploadBatch.findUnique({ where: { batchId } });
  if (!batch) return res.status(404).json({ success: false, data: null, message: "Bulk upload batch not found" });
  if (batch.status !== "draft") return res.status(409).json({ success: false, data: null, message: "Published batches cannot be discarded" });
  await prisma.questionBulkUploadBatch.delete({ where: { batchId } });
  return res.json({ success: true, message: "Bulk upload batch discarded" });
}

function downloadBulkUploadTemplate(req, res) {
  const rows = [
    Object.fromEntries(TEMPLATE_COLUMNS.map((column) => [column, ""])),
    {
      question_type: "single_choice",
      category: "modular",
      module_name: "Module 1",
      question_text: "A course fee rose from 40,000 to 46,000. By what percentage did the fee increase?",
      marks: 1,
      difficulty: "medium",
      option_1_text: "15%",
      option_1_is_correct: "TRUE",
      option_1_explanation: "Correct. The increase is 6,000 and 6,000 / 40,000 = 0.15 = 15%.",
      option_2_text: "13%",
      option_2_is_correct: "FALSE",
      option_2_explanation: "Incorrect. This divides the increase by the new fee instead of the original fee.",
      option_3_text: "6%",
      option_3_is_correct: "FALSE",
      option_3_explanation: "Incorrect. 6 is the increase in thousands, not a percentage.",
      option_4_text: "115%",
      option_4_is_correct: "FALSE",
      option_4_explanation: "Incorrect. 115% is the new fee as a percentage of the old fee.",
      option_5_text: "87%",
      option_5_is_correct: "FALSE",
      option_5_explanation: "Incorrect. 87% is the old fee as a percentage of the new fee.",
      option_6_text: "",
      option_6_is_correct: "",
      option_6_explanation: "",
      model_answer: "",
      explanation: "Percentage change = (new - original) / original x 100.",
    },
    {
      question_type: "mcq",
      category: "modular",
      module_name: "Module 2",
      question_text: "Which of the following are prime numbers? (Select all that apply)",
      marks: 1,
      difficulty: "hard",
      option_1_text: "2",
      option_1_is_correct: "TRUE",
      option_1_explanation: "Correct. 2 is the only even prime number.",
      option_2_text: "13",
      option_2_is_correct: "TRUE",
      option_2_explanation: "Correct. 13 has no divisors other than 1 and itself.",
      option_3_text: "29",
      option_3_is_correct: "TRUE",
      option_3_explanation: "Correct. 29 has no divisors other than 1 and itself.",
      option_4_text: "21",
      option_4_is_correct: "FALSE",
      option_4_explanation: "Incorrect. 21 = 3 x 7.",
      option_5_text: "37",
      option_5_is_correct: "TRUE",
      option_5_explanation: "Correct. 37 has no divisors other than 1 and itself.",
      option_6_text: "",
      option_6_is_correct: "",
      option_6_explanation: "",
      model_answer: "",
      explanation: "A prime number has exactly two divisors: 1 and itself.",
    },
    {
      question_type: "true_false",
      category: "modular",
      module_name: "Module 3",
      question_text: "The Earth takes about 24 hours to orbit the Sun.",
      marks: 1,
      difficulty: "easy",
      option_1_text: "True",
      option_1_is_correct: "FALSE",
      option_1_explanation: "Incorrect. 24 hours is one rotation on its axis; one orbit takes about 365 days.",
      option_2_text: "False",
      option_2_is_correct: "TRUE",
      option_2_explanation: "Correct. The Earth takes about 365.25 days to orbit the Sun.",
      option_3_text: "",
      option_3_is_correct: "",
      option_3_explanation: "",
      option_4_text: "",
      option_4_is_correct: "",
      option_4_explanation: "",
      option_5_text: "",
      option_5_is_correct: "",
      option_5_explanation: "",
      option_6_text: "",
      option_6_is_correct: "",
      option_6_explanation: "",
      model_answer: "",
      explanation: "A day is one rotation of the Earth; a year is one orbit around the Sun.",
    },
    {
      question_type: "short_answer",
      category: "final",
      module_name: "",
      question_text: "What is the chemical symbol for water?",
      marks: 1,
      difficulty: "medium",
      option_1_text: "",
      option_1_is_correct: "",
      option_1_explanation: "",
      option_2_text: "",
      option_2_is_correct: "",
      option_2_explanation: "",
      option_3_text: "",
      option_3_is_correct: "",
      option_3_explanation: "",
      option_4_text: "",
      option_4_is_correct: "",
      option_4_explanation: "",
      option_5_text: "",
      option_5_is_correct: "",
      option_5_explanation: "",
      option_6_text: "",
      option_6_is_correct: "",
      option_6_explanation: "",
      model_answer: "H2O",
      explanation: "Water is made of two hydrogen atoms and one oxygen atom.",
    },
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows, { header: TEMPLATE_COLUMNS }), "Questions");
  res.setHeader("Content-Disposition", "attachment; filename=question-bulk-upload-template.xlsx");
  res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").send(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
}

async function refreshBatchCounts(batchId) {
  const items = await prisma.questionBulkUploadItem.findMany({ where: { batchId }, select: { validationErrors: true } });
  const validRows = items.filter((item) => Array.isArray(item.validationErrors) && item.validationErrors.length === 0).length;
  await prisma.questionBulkUploadBatch.update({ where: { batchId }, data: { totalRows: items.length, validRows, invalidRows: items.length - validRows } });
}

module.exports = { uploadBulkQuestions, getBulkUploadItems, updateBulkUploadItem, excludeBulkUploadItem, publishBulkUpload, deleteBulkUpload, downloadBulkUploadTemplate };
