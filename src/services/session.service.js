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

  // A batch that already has a schedule can only have its UPCOMING sessions replaced
  // (replaceUpcoming: true). Sessions that have started or passed are kept as the record of
  // what was taught, with their attendance; the new schedule continues their numbering.
  const existingSessions = await sessionRepository.getSessionsByBatchId(numericBatchId);
  const now = new Date();
  const replaceUpcoming = Boolean(config && config.replaceUpcoming);
  if (existingSessions && existingSessions.length > 0 && !replaceUpcoming) {
    const error = new Error(
      "This batch already has a schedule. Choose to replace its upcoming sessions to change the weekly day and time."
    );
    error.statusCode = 409;
    throw error;
  }
  // A session counts as started once its time has come or the lecturer pressed Start
  const hasStarted = (sess) => Boolean(sess.actualStartAt) || new Date(sess.scheduledStartAt).getTime() <= now.getTime();
  const keptSessions = existingSessions.filter(hasStarted);
  const replaced = existingSessions.filter((sess) => !hasStarted(sess));
  const upcomingIds = replaced.map((sess) => sess.sessionId);

  const {
    startDate,
    academicWeeks,
    recurringDays = [6], // Default: Saturday
    startTime = "18:00",
    endTime = "20:00",
    timezone = "UTC",
  } = config || {};
  // The Zoom link carries over to the new sessions unless a new one is given
  let liveUrl = config && config.liveUrl !== undefined ? config.liveUrl : null;
  if (liveUrl === null && replaceUpcoming) {
    const counts = new Map();
    for (const sess of replaced) if (sess.liveUrl) counts.set(sess.liveUrl, (counts.get(sess.liveUrl) || 0) + 1);
    liveUrl = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }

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
  let sessionNumber = keptSessions.reduce((max, sess) => Math.max(max, sess.sessionNumber), 0) + 1;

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

  // When replacing, only sessions still ahead are created (never new ones in the past)
  const toCreate = replaceUpcoming
    ? sessions
        .filter((sess) => sess.scheduledStartAt.getTime() > now.getTime())
        .map((sess, i) => {
          const number = sessions[0].sessionNumber + i;
          return { ...sess, sessionNumber: number, title: sess.title.replace(/Lesson \d+$/, `Lesson ${number}`) };
        })
    : sessions;
  if (replaceUpcoming && toCreate.length === 0) {
    const error = new Error("The new schedule has no sessions in the future. Choose a later start date.");
    error.statusCode = 400;
    throw error;
  }

  if (upcomingIds.length > 0) await sessionRepository.deleteSessionsByIds(upcomingIds);
  await sessionRepository.createSessions(toCreate);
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

/**
 * Add one extra session to a batch, outside the generated weekly schedule (e.g. a revision
 * class). It gets the next session number. A lecturer may only add to batches they teach.
 * @param {number|string} batchIdParam
 * @param {object} input { title?, scheduledStartAt, scheduledEndAt, timezone?, liveUrl? }
 * @param {object} [user] the signed-in user (ADMIN or INSTRUCTOR)
 */
async function addExtraSession(batchIdParam, input = {}, user = null) {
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
  await assertCanManageBatch(user, batch);

  const start = new Date(input.scheduledStartAt);
  const end = new Date(input.scheduledEndAt);
  if (!input.scheduledStartAt || Number.isNaN(start.getTime()) || !input.scheduledEndAt || Number.isNaN(end.getTime())) {
    const error = new Error("A valid start and end date and time are required");
    error.statusCode = 400;
    throw error;
  }
  if (end.getTime() <= start.getTime()) {
    const error = new Error("The end time must be after the start time");
    error.statusCode = 400;
    throw error;
  }
  if (end.getTime() - start.getTime() > 12 * 60 * 60 * 1000) {
    const error = new Error("A session can be at most 12 hours long");
    error.statusCode = 400;
    throw error;
  }
  let liveUrl = null;
  if (input.liveUrl) {
    if (!isValidHttpsUrl(input.liveUrl)) {
      const error = new Error("liveUrl must be a valid secure HTTPS URL");
      error.statusCode = 400;
      throw error;
    }
    liveUrl = input.liveUrl.trim();
  } else {
    // An extra class of a Zoom batch uses the batch's Zoom link (the latest one set)
    const withLink = await require("../config/db").courseSession.findFirst({
      where: { batchId: numericBatchId, liveUrl: { not: null } },
      orderBy: { scheduledStartAt: "desc" },
      select: { liveUrl: true },
    });
    liveUrl = withLink?.liveUrl ?? null;
  }
  const title = typeof input.title === "string" && input.title.trim() ? input.title.trim().slice(0, 200) : "Extra session";

  const existing = await sessionRepository.getSessionsByBatchId(numericBatchId);
  const nextNumber = existing.reduce((max, sess) => Math.max(max, sess.sessionNumber), 0) + 1;

  await sessionRepository.createSessions([
    {
      batchId: numericBatchId,
      sessionNumber: nextNumber,
      title,
      scheduledStartAt: start,
      scheduledEndAt: end,
      timezone: typeof input.timezone === "string" && input.timezone ? input.timezone : existing[0]?.timezone || "UTC",
      liveUrl,
      status: "SCHEDULED",
    },
  ]);
  return await sessionRepository.getSessionsByBatchId(numericBatchId);
}

/**
 * Remove a session that has not started yet (e.g. an extra session added by mistake).
 * Sessions that have started or passed are kept as a record; cancel or reschedule those instead.
 */
async function deleteUpcomingSession(sessionIdParam, user = null, now = new Date()) {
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
  await assertCanManageBatch(user, existing.batch);
  if (existing.actualStartAt || new Date(existing.scheduledStartAt).getTime() <= now.getTime()) {
    const error = new Error("Only sessions that have not started yet can be removed");
    error.statusCode = 409;
    throw error;
  }
  await sessionRepository.deleteSession(numericSessionId);
  return { sessionId: numericSessionId };
}

/** Admins manage every batch; a lecturer only the batches (or whole courses) they teach */
async function assertCanManageBatch(user, batch) {
  if (!user || user.role === "ADMIN") return;
  if (user.role === "INSTRUCTOR") {
    const prisma = require("../config/db");
    const instructor = await prisma.instructor.findUnique({ where: { userId: user.userId }, select: { instructorId: true } });
    if (instructor) {
      const count = await prisma.lecturerAssignment.count({
        where: {
          instructorId: instructor.instructorId,
          OR: [{ batchId: batch.batchId }, { batchId: null, courseId: batch.courseId }],
        },
      });
      if (count > 0) return;
    }
  }
  const error = new Error("You can only manage sessions of batches you teach");
  error.statusCode = 403;
  throw error;
}

/**
 * Set (or clear, with an empty link) the Zoom link of a batch's classes. scope "upcoming"
 * changes only classes that have not started; "all" changes every class.
 */
async function setBatchZoomLink(batchIdParam, body = {}, now = new Date()) {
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
  const raw = typeof body.liveUrl === "string" ? body.liveUrl.trim() : "";
  if (raw && !isValidHttpsUrl(raw)) {
    const error = new Error("Paste the full Zoom link, starting with https://");
    error.statusCode = 400;
    throw error;
  }
  const scope = body.scope === "all" ? "all" : "upcoming";
  const prisma = require("../config/db");
  const result = await prisma.courseSession.updateMany({
    where: {
      batchId: numericBatchId,
      status: { not: "CANCELLED" },
      ...(scope === "upcoming" ? { actualStartAt: null, scheduledStartAt: { gt: now } } : {}),
    },
    data: { liveUrl: raw || null },
  });
  return { updated: result.count, liveUrl: raw || null, scope };
}

module.exports = {
  setBatchZoomLink,
  addExtraSession,
  deleteUpcomingSession,
  isValidHttpsUrl,
  createDateInTimezone,
  generateSchedule,
  getSessions,
  updateSession,
  rescheduleSession,
};
