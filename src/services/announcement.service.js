const announcementRepository = require("../repositories/announcement.repository");
const storageService = require("./storage.service");
const emailService = require("./email.service");
const { FRONTEND_URL } = require("../config/env");

/**
 * Admin announcements.
 *
 * An announcement is a Notification of type ANNOUNCEMENT. Students receive it
 * through notification_recipients, which the existing bell icon and
 * mark-as-read endpoints already read, so delivery needs no new student
 * plumbing. Students can only ever read: no endpoint here accepts student
 * input beyond marking a row read.
 */

const ALLOWED_AUDIENCE_TYPES = ["ALL", "COURSE", "BATCH", "STUDENT", "PAYMENT_STATUS"];
const ALLOWED_PAYMENT_FILTERS = ["OVERDUE", "UNPAID"];
const ALLOWED_ATTACHMENT_KINDS = ["LINK", "IMAGE", "PDF", "DOCUMENT"];

const MAX_TITLE_LENGTH = 200;
const MAX_MESSAGE_LENGTH = 10000;
const MAX_ATTACHMENTS = 10;

/** Same document formats the Materials module accepts, minus video. */
const ALLOWED_ATTACHMENT_MIMES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
];

function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function isBlank(value) {
  return value === undefined || value === null || value === "";
}

function toPositiveInt(value, label) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw httpError(`Invalid ${label}. Must be a positive integer`);
  }
  return num;
}

/**
 * Map an attachment MIME type onto the stored kind.
 * @param {string} mimetype
 * @returns {"IMAGE"|"PDF"|"DOCUMENT"}
 */
function kindFromMime(mimetype) {
  if (typeof mimetype === "string" && mimetype.startsWith("image/")) return "IMAGE";
  if (mimetype === "application/pdf") return "PDF";
  return "DOCUMENT";
}

/**
 * Accept only http(s) links, so an attachment can never carry a javascript: or
 * data: payload into the student view.
 * @param {string} rawUrl
 * @returns {string}
 */
function normalizeExternalUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw httpError("Link attachments require a URL");
  }

  const trimmed = rawUrl.trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw httpError(`Invalid attachment URL: ${trimmed}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw httpError("Attachment URLs must start with http:// or https://");
  }

  return trimmed;
}

/**
 * Validate and normalise the audience rules.
 *
 * ALL is exclusive: combining it with narrower rules would be ambiguous, since
 * the union is simply everyone.
 *
 * @param {unknown} rawAudiences
 * @returns {Array<{audienceType: string, targetId: number|null, paymentFilter: string|null}>}
 */
function normalizeAudiences(rawAudiences) {
  let list = rawAudiences;

  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      throw httpError("Invalid audience payload. Expected a JSON array");
    }
  }

  if (!Array.isArray(list) || list.length === 0) {
    throw httpError("At least one audience rule is required");
  }

  const normalized = list.map((rule) => {
    if (!rule || typeof rule !== "object") {
      throw httpError("Each audience rule must be an object");
    }

    const audienceType = String(rule.audienceType || "").toUpperCase();
    if (!ALLOWED_AUDIENCE_TYPES.includes(audienceType)) {
      throw httpError(
        `Invalid audienceType. Allowed values are: ${ALLOWED_AUDIENCE_TYPES.join(", ")}`
      );
    }

    if (audienceType === "ALL") {
      return { audienceType, targetId: null, paymentFilter: null };
    }

    if (audienceType === "PAYMENT_STATUS") {
      const paymentFilter = String(rule.paymentFilter || "").toUpperCase();
      if (!ALLOWED_PAYMENT_FILTERS.includes(paymentFilter)) {
        throw httpError(
          `Invalid paymentFilter. Allowed values are: ${ALLOWED_PAYMENT_FILTERS.join(", ")}`
        );
      }
      return { audienceType, targetId: null, paymentFilter };
    }

    // COURSE, BATCH and STUDENT each address one row
    const targetId = toPositiveInt(rule.targetId, `${audienceType.toLowerCase()} targetId`);
    return { audienceType, targetId, paymentFilter: null };
  });

  const hasAll = normalized.some((r) => r.audienceType === "ALL");
  if (hasAll && normalized.length > 1) {
    throw httpError("Audience ALL cannot be combined with other audience rules");
  }

  // Collapse duplicates so the stored rules match what the admin meant
  const seen = new Set();
  return normalized.filter((rule) => {
    const key = `${rule.audienceType}:${rule.targetId ?? ""}:${rule.paymentFilter ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Turn audience rules into the set of userIds to notify.
 *
 * Rules union together: a student matched by two rules is notified once.
 *
 * @param {Array<object>} audiences
 * @returns {Promise<number[]>} distinct userIds
 */
async function resolveRecipients(audiences) {
  const courseIds = [];
  const batchIds = [];
  const studentIds = [];
  const paymentFilters = [];
  let includeAll = false;

  for (const rule of audiences) {
    if (rule.audienceType === "ALL") includeAll = true;
    else if (rule.audienceType === "COURSE") courseIds.push(rule.targetId);
    else if (rule.audienceType === "BATCH") batchIds.push(rule.targetId);
    else if (rule.audienceType === "STUDENT") studentIds.push(rule.targetId);
    else if (rule.audienceType === "PAYMENT_STATUS") paymentFilters.push(rule.paymentFilter);
  }

  if (includeAll) {
    return Array.from(new Set(await announcementRepository.findAllStudentUserIds()));
  }

  const groups = await Promise.all([
    announcementRepository.findUserIdsByCourseIds(courseIds),
    announcementRepository.findUserIdsByBatchIds(batchIds),
    announcementRepository.findUserIdsByStudentIds(studentIds),
    ...paymentFilters.map((f) => announcementRepository.findUserIdsByInstallmentStatus(f)),
  ]);

  return Array.from(new Set(groups.flat()));
}

/**
 * How many students a set of audience rules would reach, without sending.
 * @param {object} payload
 * @returns {Promise<{recipientCount: number, audiences: object[]}>}
 */
async function previewAudience(payload = {}) {
  const audiences = normalizeAudiences(payload.audiences);
  const recipientUserIds = await resolveRecipients(audiences);

  return { recipientCount: recipientUserIds.length, audiences };
}

/**
 * Validate attachments and upload any files to R2.
 *
 * Uploaded objects land under announcements/ so they are never confused with
 * material or recording objects.
 *
 * @param {Array<object>} linkAttachments
 * @param {Array<Express.Multer.File>} files
 * @returns {Promise<Array<object>>}
 */
async function buildAttachments(linkAttachments = [], files = []) {
  const total = linkAttachments.length + files.length;
  if (total > MAX_ATTACHMENTS) {
    throw httpError(`An announcement can carry at most ${MAX_ATTACHMENTS} attachments`);
  }

  const attachments = linkAttachments.map((link) => ({
    kind: "LINK",
    fileUrl: normalizeExternalUrl(typeof link === "string" ? link : link?.fileUrl),
    fileName: typeof link === "object" && link?.fileName ? String(link.fileName) : null,
    fileSizeBytes: null,
    mimeType: null,
  }));

  for (const file of files) {
    if (!ALLOWED_ATTACHMENT_MIMES.includes(file.mimetype)) {
      throw httpError(`Unsupported attachment type: ${file.mimetype}`);
    }

    const uploaded = await storageService.uploadFile({
      buffer: file.buffer,
      originalname: file.originalname,
      mimetype: file.mimetype,
      folder: "announcements",
    });

    attachments.push({
      kind: kindFromMime(file.mimetype),
      fileUrl: uploaded.fileUrl,
      fileName: file.originalname,
      fileSizeBytes: file.size ?? null,
      mimeType: file.mimetype,
    });
  }

  return attachments;
}

/**
 * Parse the link attachments supplied alongside a multipart submission.
 * @param {unknown} raw
 * @returns {Array<object>}
 */
function parseLinkAttachments(raw) {
  if (isBlank(raw)) return [];

  let list = raw;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      throw httpError("Invalid linkAttachments payload. Expected a JSON array");
    }
  }

  if (!Array.isArray(list)) {
    throw httpError("linkAttachments must be an array");
  }

  return list;
}

const EMAIL_PARALLEL_SENDS = 5;

/** A checkbox sent as multipart text ("true") or as JSON (true) */
function isTrue(value) {
  return value === true || (typeof value === "string" && value.trim().toLowerCase() === "true");
}

/**
 * Email an announcement to its recipients, a few at a time, then record how many went out.
 * Runs after the response is sent, so a long list never holds the admin's request open; a failure
 * for one address never stops the rest.
 */
async function deliverEmails({ notificationId, title, message, attachments, userIds }) {
  let sent = 0;
  let failed = 0;
  try {
    const targets = await announcementRepository.findEmailTargets(userIds);
    const links = attachments
      .filter((a) => a.kind === "LINK")
      .map((a) => ({ label: a.fileName || a.fileUrl, url: a.fileUrl }));
    const fileCount = attachments.length - links.length;
    const portalUrl = `${FRONTEND_URL.replace(/\/$/, "")}/student/announcements`;

    for (let i = 0; i < targets.length; i += EMAIL_PARALLEL_SENDS) {
      const results = await Promise.all(
        targets.slice(i, i + EMAIL_PARALLEL_SENDS).map(async (user) => {
          try {
            const result = await emailService.sendAnnouncementEmail({
              to: user.email,
              fullName: user.fullName,
              title,
              message,
              links,
              fileCount,
              portalUrl,
            });
            return Boolean(result?.sent);
          } catch {
            return false;
          }
        })
      );
      for (const ok of results) ok ? sent++ : failed++;
    }
    // Recipients without an active account were never tried
    failed += userIds.length - targets.length;
  } catch (err) {
    console.error(`[announcement] emailing announcement ${notificationId} stopped early:`, err.message);
    failed = userIds.length - sent;
  }
  try {
    await announcementRepository.recordEmailResult(notificationId, { sent, failed });
  } catch (err) {
    console.error(`[announcement] could not record the email result of ${notificationId}:`, err.message);
  }
}

/**
 * Create and deliver an announcement.
 * @param {object} payload
 * @param {Array<Express.Multer.File>} files
 * @param {object} requester the authenticated admin
 * @returns {Promise<object>}
 */
async function createAnnouncement(payload = {}, files = [], requester = null) {
  const createdBy = Number(requester?.userId);
  if (!Number.isInteger(createdBy) || createdBy <= 0) {
    throw httpError("An authenticated administrator is required", 403);
  }

  const title = typeof payload.title === "string" ? payload.title.trim() : "";
  if (title.length === 0) {
    throw httpError("Announcement heading is required");
  }
  if (title.length > MAX_TITLE_LENGTH) {
    throw httpError(`Announcement heading must be ${MAX_TITLE_LENGTH} characters or fewer`);
  }

  const message = typeof payload.message === "string" ? payload.message.trim() : "";
  if (message.length === 0) {
    throw httpError("Announcement body is required");
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    throw httpError(`Announcement body must be ${MAX_MESSAGE_LENGTH} characters or fewer`);
  }

  const audiences = normalizeAudiences(payload.audiences);
  const recipientUserIds = await resolveRecipients(audiences);

  if (recipientUserIds.length === 0) {
    throw httpError(
      "The selected audience currently matches no enrolled students. Adjust the audience and try again."
    );
  }

  const attachments = await buildAttachments(parseLinkAttachments(payload.linkAttachments), files);
  const emailRequested = isTrue(payload.sendEmail);

  // targetType keeps the legacy column meaningful: the single rule when there is
  // one, or MIXED when several rules combine.
  const targetType = audiences.length === 1 ? audiences[0].audienceType : "MIXED";

  const notification = await announcementRepository.createAnnouncementWithRecipients({
    title,
    message,
    createdBy,
    targetType,
    audiences,
    attachments,
    recipientUserIds,
    emailRequested,
  });

  if (emailRequested) {
    void deliverEmails({
      notificationId: notification.notificationId,
      title,
      message,
      attachments,
      userIds: recipientUserIds,
    });
  }

  return {
    emailRequested,
    notificationId: notification.notificationId,
    title: notification.title,
    message: notification.message,
    createdAt: notification.createdAt,
    recipientCount: recipientUserIds.length,
    attachmentCount: attachments.length,
    audiences,
  };
}

/**
 * Paginated admin list of announcements.
 * @param {object} queryParams
 * @returns {Promise<{announcements: object[], pagination: object}>}
 */
async function listAnnouncements(queryParams = {}) {
  const { page, limit, search } = queryParams;

  let normalizedPage = 1;
  if (!isBlank(page)) {
    const num = Number(page);
    if (!Number.isInteger(num) || num <= 0) {
      throw httpError("Invalid page parameter. Must be a positive integer");
    }
    normalizedPage = num;
  }

  let normalizedLimit = 20;
  if (!isBlank(limit)) {
    const num = Number(limit);
    if (!Number.isInteger(num) || num <= 0) {
      throw httpError("Invalid limit parameter. Must be a positive integer");
    }
    if (num > 100) {
      throw httpError("Invalid limit parameter. Maximum allowed limit is 100");
    }
    normalizedLimit = num;
  }

  const where = { notifType: "ANNOUNCEMENT" };
  if (!isBlank(search) && typeof search === "string" && search.trim() !== "") {
    where.title = { contains: search.trim(), mode: "insensitive" };
  }

  const { total, announcements } = await announcementRepository.getAnnouncements({
    where,
    orderBy: { createdAt: "desc" },
    skip: (normalizedPage - 1) * normalizedLimit,
    take: normalizedLimit,
  });

  return {
    announcements,
    pagination: {
      page: normalizedPage,
      limit: normalizedLimit,
      total,
      totalPages: Math.ceil(total / normalizedLimit) || 0,
    },
  };
}

/**
 * One announcement with delivery and read statistics.
 * @param {string|number} notificationIdParam
 * @returns {Promise<object>}
 */
async function getAnnouncementDetail(notificationIdParam) {
  const notificationId = toPositiveInt(notificationIdParam, "announcement ID");

  const announcement = await announcementRepository.getAnnouncementById(notificationId);
  if (!announcement) {
    throw httpError("Announcement not found", 404);
  }

  const readCount = await announcementRepository.countReadRecipients(notificationId);

  return {
    ...announcement,
    stats: {
      recipientCount: announcement._count.recipients,
      readCount,
      unreadCount: announcement._count.recipients - readCount,
    },
  };
}

/**
 * The announcements delivered to one student.
 * @param {number} userId
 * @param {object} queryParams
 * @returns {Promise<{announcements: object[], pagination: object}>}
 */
async function listAnnouncementsForUser(userId, queryParams = {}) {
  const { page, limit } = queryParams;

  let normalizedPage = 1;
  if (!isBlank(page)) {
    const num = Number(page);
    if (Number.isInteger(num) && num > 0) normalizedPage = num;
  }

  let normalizedLimit = 20;
  if (!isBlank(limit)) {
    const num = Number(limit);
    if (Number.isInteger(num) && num > 0 && num <= 100) normalizedLimit = num;
  }

  const { total, rows } = await announcementRepository.getAnnouncementsForUser({
    userId,
    skip: (normalizedPage - 1) * normalizedLimit,
    take: normalizedLimit,
  });

  const announcements = rows.map((row) => ({
    notificationId: row.notification.notificationId,
    title: row.notification.title,
    message: row.notification.message,
    createdAt: row.notification.createdAt,
    createdBy: row.notification.creator?.fullName || null,
    isRead: row.isRead,
    readAt: row.readAt,
    attachments: row.notification.attachments.map((att) => ({
      id: att.id,
      kind: att.kind,
      fileName: att.fileName,
      fileSizeBytes: att.fileSizeBytes,
      mimeType: att.mimeType,
      // LINK targets are external and safe to hand over; managed objects are
      // reached through the authorized download route instead of their URL.
      url: att.kind === "LINK" ? att.fileUrl : null,
    })),
  }));

  return {
    announcements,
    pagination: {
      page: normalizedPage,
      limit: normalizedLimit,
      total,
      totalPages: Math.ceil(total / normalizedLimit) || 0,
    },
  };
}

/**
 * Resolve an attachment for download, enforcing that the caller may see it.
 *
 * An admin may open any attachment. A student may open one only when the
 * announcement was delivered to them; anything else answers 404 so a guessed ID
 * cannot confirm that an announcement exists.
 *
 * @param {string|number} notificationIdParam
 * @param {string|number} attachmentIdParam
 * @param {object} requester
 * @returns {Promise<{attachment: object, downloadUrl: string}>}
 */
async function getAttachmentForDownload(notificationIdParam, attachmentIdParam, requester) {
  const notificationId = toPositiveInt(notificationIdParam, "announcement ID");
  const attachmentId = toPositiveInt(attachmentIdParam, "attachment ID");

  const role = typeof requester?.role === "string" ? requester.role.toUpperCase() : null;
  if (role !== "ADMIN" && role !== "STUDENT") {
    throw httpError("Access denied", 403);
  }

  if (role === "STUDENT") {
    const delivered = await announcementRepository.isRecipient(
      Number(requester.userId),
      notificationId
    );
    if (!delivered) {
      throw httpError("Attachment not found", 404);
    }
  }

  const attachment = await announcementRepository.getAttachment(notificationId, attachmentId);
  if (!attachment) {
    throw httpError("Attachment not found", 404);
  }

  if (attachment.kind === "LINK") {
    return { attachment, downloadUrl: attachment.fileUrl };
  }

  const key = storageService.extractKeyFromUrl(attachment.fileUrl);
  if (!key) {
    // Not an object this application manages; hand back what is stored
    return { attachment, downloadUrl: attachment.fileUrl };
  }

  const downloadUrl = await storageService.getSignedDownloadUrl({
    key,
    downloadFileName: attachment.fileName || undefined,
    inline: attachment.kind === "IMAGE",
  });

  return { attachment, downloadUrl };
}

/**
 * Delete an announcement and everything it delivered.
 * @param {string|number} notificationIdParam
 * @returns {Promise<object>}
 */
async function deleteAnnouncement(notificationIdParam) {
  const notificationId = toPositiveInt(notificationIdParam, "announcement ID");

  const announcement = await announcementRepository.getAnnouncementById(notificationId);
  if (!announcement) {
    throw httpError("Announcement not found", 404);
  }

  return await announcementRepository.deleteAnnouncement(notificationId);
}

module.exports = {
  createAnnouncement,
  previewAudience,
  listAnnouncements,
  getAnnouncementDetail,
  listAnnouncementsForUser,
  getAttachmentForDownload,
  deleteAnnouncement,
  ALLOWED_AUDIENCE_TYPES,
  ALLOWED_PAYMENT_FILTERS,
  ALLOWED_ATTACHMENT_KINDS,
  ALLOWED_ATTACHMENT_MIMES,
};
