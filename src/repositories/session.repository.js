const prisma = require("../config/db");

/**
 * Bulk create sessions for a batch
 * @param {Array<object>} sessionsData
 * @returns {Promise<object>}
 */
async function createSessions(sessionsData) {
  return await prisma.courseSession.createMany({
    data: sessionsData,
  });
}

/**
 * Get all sessions for a specific batch, ordered by session number
 * @param {number} batchId
 * @returns {Promise<Array<object>>}
 */
async function getSessionsByBatchId(batchId) {
  return await prisma.courseSession.findMany({
    where: { batchId },
    orderBy: { sessionNumber: "asc" },
  });
}

/**
 * Get a single session by its ID
 * @param {number} sessionId
 * @returns {Promise<object|null>}
 */
async function getSessionById(sessionId) {
  return await prisma.courseSession.findUnique({
    where: { sessionId },
    include: {
      batch: {
        select: {
          batchId: true,
          batchName: true,
          courseId: true,
        },
      },
    },
  });
}

/**
 * Update a session (e.g. liveUrl, title, timezone)
 * @param {number} sessionId
 * @param {object} sessionData
 * @returns {Promise<object>}
 */
async function updateSession(sessionId, sessionData) {
  return await prisma.courseSession.update({
    where: { sessionId },
    data: sessionData,
  });
}

/**
 * Reschedule a single session preserving originalStartAt/EndAt if first time
 * @param {number} sessionId
 * @param {object} rescheduleData
 * @param {Date} rescheduleData.scheduledStartAt
 * @param {Date} rescheduleData.scheduledEndAt
 * @param {string} [rescheduleData.rescheduleReason]
 * @returns {Promise<object>}
 */
async function rescheduleSession(sessionId, { scheduledStartAt, scheduledEndAt, rescheduleReason }) {
  const existing = await prisma.courseSession.findUnique({
    where: { sessionId },
  });

  if (!existing) {
    const error = new Error("Session not found");
    error.statusCode = 404;
    throw error;
  }

  const updatePayload = {
    scheduledStartAt,
    scheduledEndAt,
    status: "RESCHEDULED",
    rescheduleReason: rescheduleReason || existing.rescheduleReason || null,
  };

  // Only set original timestamps on the FIRST reschedule
  if (!existing.originalStartAt) {
    updatePayload.originalStartAt = existing.scheduledStartAt;
    updatePayload.originalEndAt = existing.scheduledEndAt;
  }

  return await prisma.courseSession.update({
    where: { sessionId },
    data: updatePayload,
  });
}

/**
 * Delete all sessions for a batch (used if schedule is regenerated)
 * @param {number} batchId
 * @returns {Promise<object>}
 */
async function deleteSessionsByBatchId(batchId) {
  return await prisma.courseSession.deleteMany({
    where: { batchId },
  });
}

/** Delete the given sessions */
async function deleteSessionsByIds(sessionIds) {
  return await prisma.courseSession.deleteMany({ where: { sessionId: { in: sessionIds } } });
}

/** Delete one session */
async function deleteSession(sessionId) {
  return await prisma.courseSession.delete({ where: { sessionId } });
}

module.exports = {
  createSessions,
  getSessionsByBatchId,
  getSessionById,
  updateSession,
  rescheduleSession,
  deleteSessionsByBatchId,
  deleteSession,
  deleteSessionsByIds,
};
