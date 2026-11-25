const sessionRepository = require("../repositories/session.repository");
const batchRepository = require("../repositories/batch.repository");

/**
 * Helper to validate secure HTTPS URL
 * Production live lesson URLs must use https://
 * Rejects http://, javascript:, data:, ftp:, credentials, and malformed URLs
 * @param {string} url
 * @returns {boolean}
 */
function isValidHttpsUrl(url) {
  try {
    if (typeof url !== "string" || !url.trim()) return false;
    const trimmed = url.trim();
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Constructs a Date object corresponding to the given local wall-clock date and time in the specified IANA timezone.
 * Preserves local wall-clock time across Daylight Saving Time (DST) transitions.
 * @param {number} year - Full year (e.g. 2026)
 * @param {number} month - 1-indexed month (1-12)
 * @param {number} day - Day of month (1-31)
 * @param {number} hour - Hour (0-23)
 * @param {number} minute - Minute (0-59)
 * @param {string} [tz="UTC"] - IANA timezone string (e.g. 'Europe/London', 'Asia/Colombo')
 * @returns {Date}
 */
function createDateInTimezone(year, month, day, hour, minute, tz = "UTC") {
  const pad = (n) => String(n).padStart(2, "0");
  const dStr = `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00Z`;
  let date = new Date(dStr);

  let dtf;
  try {
    dtf = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      hour12: false,
    });
  } catch {
    return date;
  }

  for (let i = 0; i < 5; i++) {
    const parts = dtf.formatToParts(date);
    const p = {};
    for (const part of parts) p[part.type] = part.value;
    const h = parseInt(p.hour === "24" ? "0" : p.hour, 10);
    const m = parseInt(p.minute, 10);
    const d = parseInt(p.day, 10);

    const dayDiff = d - day;
    const diffMinutes = dayDiff * 1440 + (h * 60 + m) - (hour * 60 + minute);
    if (diffMinutes === 0) break;
    date = new Date(date.getTime() - diffMinutes * 60000);
  }
  return date;
}

/**
 * Generate academic session schedule for a batch
 * @param {number|string} batchIdParam
 * @param {object} config
 * @returns {Promise<Array<object>>}
 */
async function generateSchedule(batchIdParam, config) {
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

  // Check if sessions have already been generated for this batch (duplicate protection)
  const existingSessions = await sessionRepository.getSessionsByBatchId(numericBatchId);
  if (existingSessions && existingSessions.length > 0) {
    const error = new Error("Sessions have already been generated for this batch.");
    error.statusCode = 409;
    throw error;
  }

  const {
    startDate,
    academicWeeks,
    recurringDays = [6], // Default: Saturday
    startTime = "18:00",
    endTime = "20:00",
    timezone = "UTC",
    liveUrl = null,
  } = config || {};

  if (!startDate || isNaN(new Date(startDate).getTime())) {
    const error = new Error("Valid start date is required");
    error.statusCode = 400;
    throw error;
  }

  const weeks = Number(academicWeeks);
  if (!Number.isInteger(weeks) || weeks < 1) {
    const error = new Error("academicWeeks must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  // Validate times
  const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
  if (!timeRegex.test(startTime) || !timeRegex.test(endTime)) {
    const error = new Error("startTime and endTime must be in HH:mm format (e.g. 18:00)");
    error.statusCode = 400;
    throw error;
  }

  const [startH, startM] = startTime.split(":").map(Number);
  const [endH, endM] = endTime.split(":").map(Number);
  if (endH * 60 + endM <= startH * 60 + startM) {
    const error = new Error("endTime must be strictly after startTime");
    error.statusCode = 400;
    throw error;
  }

  if (liveUrl && !isValidHttpsUrl(liveUrl)) {
    const error = new Error("liveUrl must be a valid secure HTTPS URL");
    error.statusCode = 400;
    throw error;
  }

  const normalizedDays = (Array.isArray(recurringDays) ? recurringDays : [recurringDays])
    .map(Number)
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);

  if (normalizedDays.length === 0) {
    normalizedDays.push(6); // Default Saturday
  }

  // Parse startDate into calendar date components
  let startYear, startMonth, startDay;
  if (typeof startDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(startDate)) {
    const parts = startDate.substring(0, 10).split("-").map(Number);
    startYear = parts[0];
    startMonth = parts[1] - 1;
    startDay = parts[2];
  } else {
    const s = new Date(startDate);
    startYear = s.getUTCFullYear();
    startMonth = s.getUTCMonth();
    startDay = s.getUTCDate();
  }

  const sessions = [];
  let sessionNumber = 1;

  for (let week = 0; week < weeks; week++) {
    for (const targetDay of normalizedDays) {
      const baseCal = new Date(Date.UTC(startYear, startMonth, startDay + week * 7));
      const currentDay = baseCal.getUTCDay();
      const diff = (targetDay - currentDay + 7) % 7;
      const targetCal = new Date(Date.UTC(startYear, startMonth, startDay + week * 7 + diff));

      const y = targetCal.getUTCFullYear();
      const m = targetCal.getUTCMonth() + 1;
      const d = targetCal.getUTCDate();

      const scheduledStart = createDateInTimezone(y, m, d, startH, startM, timezone);
      const scheduledEnd = createDateInTimezone(y, m, d, endH, endM, timezone);

      sessions.push({
        batchId: numericBatchId,
        sessionNumber,
        title: `Week ${week + 1} - Lesson ${sessionNumber}`,
        scheduledStartAt: scheduledStart,
        scheduledEndAt: scheduledEnd,
        timezone: timezone || "UTC",
        liveUrl: liveUrl ? liveUrl.trim() : null,
        status: "SCHEDULED",
      });

      sessionNumber++;
    }
  }

  // Persist newly generated sessions without silent overwrite
  await sessionRepository.createSessions(sessions);
  return await sessionRepository.getSessionsByBatchId(numericBatchId);
}

/**
 * Get all sessions for a batch
 * @param {number|string} batchIdParam
 * @returns {Promise<Array<object>>}
 */
async function getSessions(batchIdParam) {
  const numericBatchId = Number(batchIdParam);
  if (!Number.isInteger(numericBatchId) || numericBatchId <= 0) {
    const error = new Error("Invalid batch ID");
    error.statusCode = 400;
    throw error;
  }
  return await sessionRepository.getSessionsByBatchId(numericBatchId);
}

/**
 * Update session details (e.g., liveUrl, title)
 * @param {number|string} sessionIdParam
 * @param {object} updateData
 * @returns {Promise<object>}
 */
async function updateSession(sessionIdParam, updateData) {
  const numericSessionId = Number(sessionIdParam);
  if (!Number.isInteger(numericSessionId) || numericSessionId <= 0) {
    const error = new Error("Invalid session ID");
    error.statusCode = 400;
    throw error;
  }

  const existing = await sessionRepository.getSessionById(numericSessionId);
  if (!existing) {
    const error = new Error("Session not found");
    error.statusCode = 404;
    throw error;
  }

  const payload = {};
  if (updateData.title !== undefined) {
    payload.title = updateData.title ? updateData.title.trim() : null;
  }
  if (updateData.liveUrl !== undefined) {
    if (updateData.liveUrl !== null && updateData.liveUrl !== "") {
      if (!isValidHttpsUrl(updateData.liveUrl)) {
        const error = new Error("liveUrl must be a valid secure HTTPS URL");
        error.statusCode = 400;
        throw error;
      }
      payload.liveUrl = updateData.liveUrl.trim();
    } else {
      payload.liveUrl = null;
    }
  }

  return await sessionRepository.updateSession(numericSessionId, payload);
}

/**
 * Reschedule a single session
 * @param {number|string} sessionIdParam
 * @param {object} rescheduleData
 * @returns {Promise<object>}
 */
async function rescheduleSession(sessionIdParam, rescheduleData) {
  const numericSessionId = Number(sessionIdParam);
  if (!Number.isInteger(numericSessionId) || numericSessionId <= 0) {
    const error = new Error("Invalid session ID");
    error.statusCode = 400;
    throw error;
  }

  const { scheduledStartAt, scheduledEndAt, rescheduleReason } = rescheduleData || {};

  if (!scheduledStartAt || isNaN(new Date(scheduledStartAt).getTime())) {
    const error = new Error("Valid scheduledStartAt timestamp is required");
    error.statusCode = 400;
    throw error;
  }

  if (!scheduledEndAt || isNaN(new Date(scheduledEndAt).getTime())) {
    const error = new Error("Valid scheduledEndAt timestamp is required");
    error.statusCode = 400;
    throw error;
  }

  const parsedStart = new Date(scheduledStartAt);
  const parsedEnd = new Date(scheduledEndAt);

  if (parsedEnd.getTime() <= parsedStart.getTime()) {
    const error = new Error("scheduledEndAt must be after scheduledStartAt");
    error.statusCode = 400;
    throw error;
  }

  return await sessionRepository.rescheduleSession(numericSessionId, {
    scheduledStartAt: parsedStart,
    scheduledEndAt: parsedEnd,
    rescheduleReason: rescheduleReason ? rescheduleReason.trim() : null,
  });
}

module.exports = {
  isValidHttpsUrl,
  createDateInTimezone,
  generateSchedule,
  getSessions,
  updateSession,
  rescheduleSession,
};
