const examRepository = require("../repositories/exam.repository");
const batchRepository = require("../repositories/batch.repository");
const { isValidHttpsUrl } = require("./session.service");

const ALLOWED_EXAM_TYPES = ["MIDTERM", "FINAL", "QUIZ", "MOCK"];

/**
 * Create an exam for a batch (Mock or Final exam)
 * @param {number|string} batchIdParam
 * @param {object} examData
 * @param {number} userId - Authenticated user ID (REQUIRED)
 * @returns {Promise<object>}
 */
async function createExam(batchIdParam, examData, userId) {
  const numericBatchId = Number(batchIdParam);
  if (!Number.isInteger(numericBatchId) || numericBatchId <= 0) {
    const error = new Error("Invalid batch ID");
    error.statusCode = 400;
    throw error;
  }

  const batch = await batchRepository.getBatchById(numericBatchId);
  if (!batch) {
    const error = new Error("Batch not found");
    error.statusCode = 404;
    throw error;
  }

  // Exam.createdBy is strictly REQUIRED
  const numericUserId = Number(userId);
  if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
    const error = new Error("Authenticated user ID is required to create an exam");
    error.statusCode = 401;
    throw error;
  }

  const {
    title,
    examType = "MOCK",
    startAt,
    endAt,
    totalMarks,
    passMarks,
    liveStreamUrl = null,
    status,
  } = examData || {};

  if (!title || typeof title !== "string" || !title.trim()) {
    const error = new Error("Exam title is required");
    error.statusCode = 400;
    throw error;
  }

  const normalizedExamType = (examType || "").toUpperCase().trim();
  if (!ALLOWED_EXAM_TYPES.includes(normalizedExamType)) {
    const error = new Error(`Invalid exam type. Allowed: ${ALLOWED_EXAM_TYPES.join(", ")}`);
    error.statusCode = 400;
    throw error;
  }

  if (!startAt || isNaN(new Date(startAt).getTime())) {
    const error = new Error("Valid startAt date/time is required");
    error.statusCode = 400;
    throw error;
  }

  if (!endAt || isNaN(new Date(endAt).getTime())) {
    const error = new Error("Valid endAt date/time is required");
    error.statusCode = 400;
    throw error;
  }

  const parsedStart = new Date(startAt);
  const parsedEnd = new Date(endAt);

  if (parsedEnd.getTime() <= parsedStart.getTime()) {
    const error = new Error("endAt must be strictly after startAt");
    error.statusCode = 400;
    throw error;
  }

  // Derive durationMins server-side from timestamps
  const durationMins = Math.round((parsedEnd.getTime() - parsedStart.getTime()) / (1000 * 60));
  if (durationMins <= 0) {
    const error = new Error("duration must be greater than 0 minutes");
    error.statusCode = 400;
    throw error;
  }

  // Explicit totalMarks validation (no silent default)
  if (totalMarks === undefined || totalMarks === null || totalMarks === "" || isNaN(Number(totalMarks))) {
    const error = new Error("totalMarks is required and must be a number");
    error.statusCode = 400;
    throw error;
  }
  const numericTotalMarks = Number(totalMarks);
  if (numericTotalMarks <= 0) {
    const error = new Error("totalMarks must be strictly greater than 0");
    error.statusCode = 400;
    throw error;
  }

  // Explicit passMarks validation (no silent default)
  if (passMarks === undefined || passMarks === null || passMarks === "" || isNaN(Number(passMarks))) {
    const error = new Error("passMarks is required and must be a number");
    error.statusCode = 400;
    throw error;
  }
  const numericPassMarks = Number(passMarks);
  if (numericPassMarks < 0) {
    const error = new Error("passMarks must be non-negative (>= 0)");
    error.statusCode = 400;
    throw error;
  }
  if (numericPassMarks > numericTotalMarks) {
    const error = new Error(`passMarks (${numericPassMarks}) cannot exceed totalMarks (${numericTotalMarks})`);
    error.statusCode = 400;
    throw error;
  }

  if (liveStreamUrl) {
    if (!isValidHttpsUrl(liveStreamUrl)) {
      const error = new Error("liveStreamUrl must be a valid secure HTTPS URL");
      error.statusCode = 400;
      throw error;
    }
  }

  // Explicit status assignment: new batch exams are unpublished DRAFT by default
  let examStatus = "DRAFT";
  if (status !== undefined && status !== null && status !== "") {
    const s = String(status).toUpperCase().trim();
    const ALLOWED_EXAM_STATUSES = ["DRAFT", "PUBLISHED", "COMPLETED"];
    if (!ALLOWED_EXAM_STATUSES.includes(s)) {
      const error = new Error(`Invalid exam status '${s}'. Allowed: ${ALLOWED_EXAM_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    examStatus = s;
  }

  const payload = {
    batchId: numericBatchId,
    title: title.trim(),
    examType: normalizedExamType,
    startAt: parsedStart,
    endAt: parsedEnd,
    totalMarks: numericTotalMarks,
    passMarks: numericPassMarks,
    durationMins,
    liveStreamUrl: liveStreamUrl ? liveStreamUrl.trim() : null,
    status: examStatus,
    createdBy: numericUserId,
  };

  return await examRepository.createExam(payload);
}

/**
 * Get all exams for a batch
 * @param {number|string} batchIdParam
 * @returns {Promise<Array<object>>}
 */
async function getExams(batchIdParam) {
  const numericBatchId = Number(batchIdParam);
  if (!Number.isInteger(numericBatchId) || numericBatchId <= 0) {
    const error = new Error("Invalid batch ID");
    error.statusCode = 400;
    throw error;
  }
  return await examRepository.getExamsByBatchId(numericBatchId);
}

/**
 * Update an exam
 * @param {number|string} examIdParam
 * @param {object} updateData
 * @returns {Promise<object>}
 */
async function updateExam(examIdParam, updateData) {
  const numericExamId = Number(examIdParam);
  if (!Number.isInteger(numericExamId) || numericExamId <= 0) {
    const error = new Error("Invalid exam ID");
    error.statusCode = 400;
    throw error;
  }

  const existing = await examRepository.getExamById(numericExamId);
  if (!existing) {
    const error = new Error("Exam not found");
    error.statusCode = 404;
    throw error;
  }

  const payload = {};
  if (updateData.title !== undefined) payload.title = updateData.title.trim();

  // Validate timestamps and re-derive durationMins if updated
  if (updateData.startAt !== undefined || updateData.endAt !== undefined) {
    const effectiveStart = updateData.startAt !== undefined ? new Date(updateData.startAt) : new Date(existing.startAt);
    const effectiveEnd = updateData.endAt !== undefined ? new Date(updateData.endAt) : new Date(existing.endAt);

    if (isNaN(effectiveStart.getTime()) || isNaN(effectiveEnd.getTime())) {
      const error = new Error("Valid startAt and endAt date/time are required");
      error.statusCode = 400;
      throw error;
    }
    if (effectiveEnd.getTime() <= effectiveStart.getTime()) {
      const error = new Error("endAt must be strictly after startAt");
      error.statusCode = 400;
      throw error;
    }

    if (updateData.startAt !== undefined) payload.startAt = effectiveStart;
    if (updateData.endAt !== undefined) payload.endAt = effectiveEnd;
    payload.durationMins = Math.round((effectiveEnd.getTime() - effectiveStart.getTime()) / (1000 * 60));
  }

  // Validate totalMarks and passMarks if updated
  if (updateData.totalMarks !== undefined || updateData.passMarks !== undefined) {
    const effectiveTotal = updateData.totalMarks !== undefined ? Number(updateData.totalMarks) : Number(existing.totalMarks);
    const effectivePass = updateData.passMarks !== undefined ? Number(updateData.passMarks) : Number(existing.passMarks);

    if (updateData.totalMarks !== undefined) {
      if (isNaN(effectiveTotal) || effectiveTotal <= 0) {
        const error = new Error("totalMarks must be strictly greater than 0");
        error.statusCode = 400;
        throw error;
      }
      payload.totalMarks = effectiveTotal;
    }

    if (updateData.passMarks !== undefined) {
      if (isNaN(effectivePass) || effectivePass < 0) {
        const error = new Error("passMarks must be non-negative (>= 0)");
        error.statusCode = 400;
        throw error;
      }
      payload.passMarks = effectivePass;
    }

    if (effectivePass > effectiveTotal) {
      const error = new Error(`passMarks (${effectivePass}) cannot exceed totalMarks (${effectiveTotal})`);
      error.statusCode = 400;
      throw error;
    }
  }

  if (updateData.status !== undefined) {
    const s = String(updateData.status).toUpperCase().trim();
    const ALLOWED_EXAM_STATUSES = ["DRAFT", "PUBLISHED", "COMPLETED"];
    if (!ALLOWED_EXAM_STATUSES.includes(s)) {
      const error = new Error(`Invalid exam status '${s}'. Allowed: ${ALLOWED_EXAM_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    payload.status = s;
  }

  if (updateData.liveStreamUrl !== undefined) {
    if (updateData.liveStreamUrl !== null && updateData.liveStreamUrl !== "") {
      if (!isValidHttpsUrl(updateData.liveStreamUrl)) {
        const error = new Error("liveStreamUrl must be a valid secure HTTPS URL");
        error.statusCode = 400;
        throw error;
      }
      payload.liveStreamUrl = updateData.liveStreamUrl.trim();
    } else {
      payload.liveStreamUrl = null;
    }
  }

  return await examRepository.updateExam(numericExamId, payload);
}

/**
 * Delete an exam
 * @param {number|string} examIdParam
 * @returns {Promise<object>}
 */
async function deleteExam(examIdParam) {
  const numericExamId = Number(examIdParam);
  if (!Number.isInteger(numericExamId) || numericExamId <= 0) {
    const error = new Error("Invalid exam ID");
    error.statusCode = 400;
    throw error;
  }

  const existing = await examRepository.getExamById(numericExamId);
  if (!existing) {
    const error = new Error("Exam not found");
    error.statusCode = 404;
    throw error;
  }

  return await examRepository.deleteExam(numericExamId);
}

module.exports = {
  createExam,
  getExams,
  updateExam,
  deleteExam,
};
