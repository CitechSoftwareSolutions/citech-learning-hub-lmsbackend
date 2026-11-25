const prisma = require("../config/db");

/**
 * Create an exam for a batch
 * @param {object} examData
 * @returns {Promise<object>}
 */
async function createExam(examData) {
  return await prisma.exam.create({
    data: examData,
  });
}

/**
 * Get all exams for a batch
 * @param {number} batchId
 * @returns {Promise<Array<object>>}
 */
async function getExamsByBatchId(batchId) {
  return await prisma.exam.findMany({
    where: { batchId },
    orderBy: { startAt: "asc" },
  });
}

/**
 * Get a single exam by ID
 * @param {number} examId
 * @returns {Promise<object|null>}
 */
async function getExamById(examId) {
  return await prisma.exam.findUnique({
    where: { examId },
  });
}

/**
 * Update an exam
 * @param {number} examId
 * @param {object} updateData
 * @returns {Promise<object>}
 */
async function updateExam(examId, updateData) {
  return await prisma.exam.update({
    where: { examId },
    data: updateData,
  });
}

/**
 * Delete an exam
 * @param {number} examId
 * @returns {Promise<object>}
 */
async function deleteExam(examId) {
  return await prisma.exam.delete({
    where: { examId },
  });
}

module.exports = {
  createExam,
  getExamsByBatchId,
  getExamById,
  updateExam,
  deleteExam,
};
