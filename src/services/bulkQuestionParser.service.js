const XLSX = require("xlsx");
const { validateQuestionItem } = require("./bulkQuestionValidation.service");

const TEMPLATE_COLUMNS = [
  "question_type", "category", "module_name", "question_text", "marks", "difficulty",
  "option_1_text", "option_1_is_correct", "option_1_explanation",
  "option_2_text", "option_2_is_correct", "option_2_explanation",
  "option_3_text", "option_3_is_correct", "option_3_explanation",
  "option_4_text", "option_4_is_correct", "option_4_explanation",
  "option_5_text", "option_5_is_correct", "option_5_explanation",
  "option_6_text", "option_6_is_correct", "option_6_explanation",
  "model_answer", "explanation",
];

function normalizeHeader(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, "_");
}

function parseBooleanValue(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value === 1;
  const str = String(value || "").trim().toLowerCase();
  return ["true", "yes", "y", "1", "t", "correct"].includes(str);
}

function normalizeRow(row) {
  const result = {};
  for (const [key, value] of Object.entries(row)) result[normalizeHeader(key)] = value;
  const options = [];
  for (let index = 1; index <= 6; index += 1) {
    const text = result[`option_${index}_text`];
    const isCorrectRaw = result[`option_${index}_is_correct`];
    const explanation = result[`option_${index}_explanation`] || result[`option_${index}_rationale`];

    if (text !== undefined && text !== null && String(text).trim() !== "") {
      options.push({
        option_text: String(text).trim(),
        is_correct: parseBooleanValue(isCorrectRaw),
        explanation: explanation !== undefined && explanation !== null ? String(explanation).trim() : "",
      });
    }
  }
  return { ...result, options };
}

async function parseQuestionFile(buffer, courseId) {
  const workbook = XLSX.read(buffer, { type: "buffer" });
  const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!firstSheet) return { items: [], totalRows: 0, validRows: 0 };
  const rows = XLSX.utils.sheet_to_json(firstSheet, { defval: "", raw: true });
  const items = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = normalizeRow(rows[index]);
    const hasData = Object.entries(row).some(([key, value]) => key !== "options" && String(value).trim() !== "");
    if (!hasData) continue;
    const parsed = await validateQuestionItem(row, courseId);
    items.push({ row_number: index + 2, ...parsed });
  }
  return { items, totalRows: items.length, validRows: items.filter((item) => item.is_valid).length };
}

module.exports = { parseQuestionFile, TEMPLATE_COLUMNS };