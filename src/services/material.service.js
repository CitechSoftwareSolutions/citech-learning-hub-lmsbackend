const materialRepository = require("../repositories/material.repository");
const storageService = require("./storage.service");
const pdfService = require("./pdf.service");
const { normalizeAudienceTeams } = require("../config/studentTeams");

/**
 * A material is described by two independent axes:
 *
 *   category     what it is academically (Short Note, Summary, ...)
 *   materialType how it reaches the student (PDF, DOCUMENT, IMAGE, LINK, TEXT)
 *
 * VIDEO is deliberately absent from both lists: those rows belong to the
 * Recordings module (/api/recordings) and this service refuses to read or write
 * them so the two features can never corrupt each other's data.
 */
const ALLOWED_MATERIAL_TYPES = ["PDF", "DOCUMENT", "IMAGE", "LINK", "TEXT"];
const ALLOWED_CATEGORIES = [
  "SHORT_NOTE",
  "SUMMARY",
  "LECTURE_MATERIAL",
  "GUIDELINE",
  "OTHER",
];

/**
 * Delivery formats offered for each category. Every category currently accepts
 * every format; the map exists so a category can be narrowed later by editing
 * one entry instead of hunting through validation branches.
 */
const CATEGORY_ALLOWED_TYPES = {
  SHORT_NOTE: ["PDF", "DOCUMENT", "IMAGE", "LINK", "TEXT"],
  SUMMARY: ["PDF", "DOCUMENT", "IMAGE", "LINK", "TEXT"],
  LECTURE_MATERIAL: ["PDF", "DOCUMENT", "IMAGE", "LINK", "TEXT"],
  GUIDELINE: ["PDF", "DOCUMENT", "IMAGE", "LINK", "TEXT"],
  OTHER: ["PDF", "DOCUMENT", "IMAGE", "LINK", "TEXT"],
};

const CATEGORY_LABELS = {
  SHORT_NOTE: "Short Note",
  SUMMARY: "Summary",
  LECTURE_MATERIAL: "Lecture Material",
  GUIDELINE: "Guideline",
  OTHER: "Other",
};

const VIDEO_DISALLOWED_MESSAGE = "Video materials must be managed via the Recordings module";
const ALLOWED_VISIBILITY_VALUES = ["VISIBLE", "HIDDEN"];
const ALLOWED_STATUS_VALUES = ["ACTIVE", "INACTIVE"];

const ALLOWED_DOCUMENT_MIMES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "application/rtf",
  "application/zip",
];

const ALLOWED_IMAGE_MIMES = [
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/tiff",
];

const R2_MATERIAL_FOLDER = "materials";

// Upper bound for a course week. Courses carry their own durationWeeks, which
// is the value actually enforced; this only stops absurd input early.
const MAX_WEEK_NUMBER = 104;
// Upper bound on batches one course-wide upload can target
const MAX_TARGET_BATCHES = 50;

/**
 * Build an Error carrying an HTTP status code for the controller layer.
 * @param {string} message
 * @param {number} [statusCode]
 * @returns {Error}
 */
function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

/**
 * Treat undefined, null and "" as "not supplied". Multipart form fields always
 * arrive as strings, so an omitted field is an empty string, not undefined.
 * @param {*} value
 * @returns {boolean}
 */
function isBlank(value) {
  return value === undefined || value === null || value === "";
}

/**
 * Validate and normalize a material category.
 * @param {*} value
 * @returns {string}
 */
function normalizeCategory(value) {
  if (typeof value !== "string") {
    throw httpError(
      `Invalid material category. Allowed values are: ${ALLOWED_CATEGORIES.join(", ")}`
    );
  }
  const upper = value.trim().toUpperCase();
  if (!ALLOWED_CATEGORIES.includes(upper)) {
    throw httpError(
      `Invalid material category. Allowed values are: ${ALLOWED_CATEGORIES.join(", ")}`
    );
  }
  return upper;
}

/**
 * Validate and normalize a material type, refusing VIDEO outright.
 * @param {*} value
 * @returns {string}
 */
function normalizeMaterialType(value) {
  if (typeof value !== "string") {
    throw httpError(
      `Invalid material type. Allowed values are: ${ALLOWED_MATERIAL_TYPES.join(", ")}`
    );
  }
  const upper = value.trim().toUpperCase();
  if (upper === "VIDEO") {
    throw httpError(VIDEO_DISALLOWED_MESSAGE);
  }
  if (!ALLOWED_MATERIAL_TYPES.includes(upper)) {
    throw httpError(
      `Invalid material type. Allowed values are: ${ALLOWED_MATERIAL_TYPES.join(", ")}`
    );
  }
  return upper;
}

/**
 * Reject combinations the upload flow does not offer.
 * @param {string} category
 * @param {string} materialType
 */
function assertCategoryAllowsType(category, materialType) {
  const allowed = CATEGORY_ALLOWED_TYPES[category];
  if (!allowed || !allowed.includes(materialType)) {
    throw httpError(
      `Material type ${materialType} is not available for category ${CATEGORY_LABELS[category] || category}. Allowed types are: ${(allowed || []).join(", ")}`
    );
  }
}

/**
 * Parse a boolean that may arrive as a real boolean or as a multipart string.
 * @param {*} value
 * @param {string} fieldName
 * @returns {boolean}
 */
/**
 * A week number, or null when the material is not tied to one.
 *
 * The ceiling is a sanity bound only; the real limit is the course's own
 * durationWeeks, which is checked once the course is known.
 *
 * @param {*} value
 * @returns {number|null}
 */
function normalizeWeekNumber(value) {
  if (isBlank(value)) return null;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1 || num > MAX_WEEK_NUMBER) {
    throw httpError(`weekNumber must be an integer between 1 and ${MAX_WEEK_NUMBER}`);
  }
  return num;
}

/**
 * Reject a week that falls outside the course it is being filed under, so a
 * typo cannot hide a material in a week no student will ever look at.
 *
 * @param {number|null} weekNumber
 * @param {object|null} course
 */
function assertWeekFitsCourse(weekNumber, course) {
  if (weekNumber === null || !course) return;
  const duration = Number(course.durationWeeks);
  if (Number.isInteger(duration) && duration > 0 && weekNumber > duration) {
    throw httpError(
      `Week ${weekNumber} is outside this course, which runs for ${duration} week${duration === 1 ? "" : "s"}`
    );
  }
}

function normalizeBoolean(value, fieldName) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(lower)) return true;
    if (["false", "0", "no", "off"].includes(lower)) return false;
  }
  throw httpError(`${fieldName} must be a boolean value (true or false)`);
}

/**
 * Validate an HTTP/HTTPS external resource URL.
 * @param {*} value
 * @returns {string}
 */
function normalizeExternalUrl(value) {
  if (!value || typeof value !== "string" || value.trim().length === 0) {
    throw httpError("A valid URL (fileUrl) is required for LINK material");
  }
  const trimmed = value.trim();
  if (!/^https?:\/\/.+/i.test(trimmed)) {
    throw httpError("fileUrl must be a valid HTTP/HTTPS URL");
  }
  return trimmed;
}

/**
 * Check an uploaded file's MIME type against the declared material type.
 * @param {string} materialType
 * @param {Express.Multer.File} file
 */
function assertFileMatchesType(materialType, file) {
  if (materialType === "PDF") {
    if (file.mimetype !== "application/pdf") {
      throw httpError("Invalid file format for PDF material. Expected application/pdf");
    }
    return;
  }
  if (materialType === "DOCUMENT") {
    if (!ALLOWED_DOCUMENT_MIMES.includes(file.mimetype)) {
      throw httpError("Invalid file format for DOCUMENT material");
    }
    return;
  }
  if (materialType === "IMAGE") {
    if (!ALLOWED_IMAGE_MIMES.includes(file.mimetype)) {
      throw httpError(
        `Invalid file format for IMAGE material. Allowed formats are: ${ALLOWED_IMAGE_MIMES.join(", ")}`
      );
    }
  }
}

/**
 * Turn a title into a safe PDF filename for a generated summary.
 * @param {string} title
 * @returns {string}
 */
function summaryFileName(title) {
  const base = String(title || "summary")
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || "summary"}.pdf`;
}

/**
 * Render an admin-typed summary to PDF and store it in R2.
 * @param {object} params
 * @param {string} params.title
 * @param {string} params.textContent
 * @param {string} params.category
 * @returns {Promise<{ key: string, fileUrl: string, fileName: string, fileSizeBytes: number, mimeType: string }>}
 */
async function renderAndStoreSummaryPdf({ title, textContent, category }) {
  const pdfBuffer = await pdfService.generateSummaryPdf({
    title,
    content: textContent,
    subtitle: CATEGORY_LABELS[category] || undefined,
  });

  const fileName = summaryFileName(title);
  const uploadResult = await storageService.uploadFile({
    buffer: pdfBuffer,
    originalname: fileName,
    mimetype: "application/pdf",
    folder: R2_MATERIAL_FOLDER,
  });

  return {
    key: uploadResult.key,
    fileUrl: uploadResult.fileUrl,
    fileName,
    fileSizeBytes: pdfBuffer.length,
    mimeType: "application/pdf",
  };
}

/**
 * Validate a non-empty summary body.
 * @param {*} value
 * @returns {string}
 */
function normalizeTextContent(value) {
  if (!value || typeof value !== "string" || value.trim().length === 0) {
    throw httpError("Summary text (textContent) is required for TEXT material");
  }
  if (value.length > pdfService.MAX_TEXT_LENGTH) {
    throw httpError(
      `Summary text is too long. Maximum allowed length is ${pdfService.MAX_TEXT_LENGTH} characters`
    );
  }
  return value;
}

/**
 * The batches a new material goes to.
 *
 * A course-wide upload sends batchIds (an array, JSON array string or
 * comma-separated string, since materials arrive as multipart form data); a
 * single-batch upload sends batchId as before.
 *
 * @param {*} batchIds
 * @param {*} batchId
 * @returns {number[]}
 */
function normalizeTargetBatchIds(batchIds, batchId) {
  if (isBlank(batchIds)) {
    if (isBlank(batchId) || !Number.isInteger(Number(batchId)) || Number(batchId) <= 0) {
      throw httpError("Batch ID is required and must be a positive integer");
    }
    return [Number(batchId)];
  }

  let list = batchIds;
  if (typeof batchIds === "string") {
    const trimmed = batchIds.trim();
    if (trimmed.startsWith("[")) {
      try {
        list = JSON.parse(trimmed);
      } catch {
        throw httpError("batchIds must be a list of batch IDs");
      }
    } else {
      list = trimmed.split(",");
    }
  }
  if (!Array.isArray(list)) {
    throw httpError("batchIds must be a list of batch IDs");
  }

  const ids = [...new Set(list.filter((v) => !isBlank(v) && String(v).trim() !== "").map(Number))];
  if (ids.length === 0) {
    throw httpError("Select at least one batch");
  }
  if (ids.some((id) => !Number.isInteger(id) || id <= 0)) {
    throw httpError("Every batch ID must be a positive integer");
  }
  if (ids.length > MAX_TARGET_BATCHES) {
    throw httpError(`A material can be sent to at most ${MAX_TARGET_BATCHES} batches at once`);
  }
  return ids;
}

/**
 * Validate and create a new LectureMaterial (LMS-MAT-02)
 * @param {object} inputData
 * @param {Express.Multer.File} [file]
 * @param {number} uploaderId
 * @returns {Promise<object>}
 */
async function createMaterial(inputData, file, uploaderId) {
  if (!inputData || typeof inputData !== "object") {
    throw httpError("Request body is required");
  }

  const {
    moduleId,
    batchId,
    batchIds,
    audienceTeams,
    category,
    materialType,
    weekNumber,
    title,
    description,
    fileUrl,
    textContent,
    allowDownload,
    durationSecs,
    pageCount,
    version,
    visibility,
    deadlineAt,
    status,
  } = inputData;

  // 1. Validate uploaderId from auth token
  if (!uploaderId || !Number.isInteger(Number(uploaderId)) || Number(uploaderId) <= 0) {
    throw httpError("Authenticated user ID is required", 401);
  }
  const numericUploaderId = Number(uploaderId);

  // 2. Validate moduleId
  if (isBlank(moduleId) || !Number.isInteger(Number(moduleId)) || Number(moduleId) <= 0) {
    throw httpError("Module ID is required and must be a positive integer");
  }
  const numericModuleId = Number(moduleId);

  // 3. Validate the target batch (batchId) or batches (batchIds, course-wide upload)
  const targetBatchIds = normalizeTargetBatchIds(batchIds, batchId);

  // 3b. Which teams of those batches may see it ([] = everyone)
  const normalizedAudienceTeams = normalizeAudienceTeams(audienceTeams);

  // 4. Validate title
  if (typeof title !== "string" || title.trim().length === 0) {
    throw httpError("Title is required and cannot be empty");
  }
  const normalizedTitle = title.trim();

  // 5. Validate materialType (VIDEO is rejected here, before anything else runs)
  if (isBlank(materialType)) {
    throw httpError(
      `Invalid material type. Allowed values are: ${ALLOWED_MATERIAL_TYPES.join(", ")}`
    );
  }
  const upperMaterialType = normalizeMaterialType(materialType);

  // 6. Validate category and the category/type pairing
  if (isBlank(category)) {
    throw httpError(
      `Material category is required. Allowed values are: ${ALLOWED_CATEGORIES.join(", ")}`
    );
  }
  const normalizedCategory = normalizeCategory(category);
  assertCategoryAllowsType(normalizedCategory, upperMaterialType);

  // 7. Validate optional description
  let normalizedDescription = null;
  if (!isBlank(description)) {
    if (typeof description !== "string") {
      throw httpError("description must be a string");
    }
    normalizedDescription = description.trim() || null;
  }

  // 8. Validate visibility
  let normalizedVisibility = "VISIBLE";
  if (!isBlank(visibility)) {
    if (typeof visibility !== "string") {
      throw httpError(
        `Invalid visibility. Allowed values are: ${ALLOWED_VISIBILITY_VALUES.join(", ")}`
      );
    }
    const upperVis = visibility.trim().toUpperCase();
    if (!ALLOWED_VISIBILITY_VALUES.includes(upperVis)) {
      throw httpError(
        `Invalid visibility. Allowed values are: ${ALLOWED_VISIBILITY_VALUES.join(", ")}`
      );
    }
    normalizedVisibility = upperVis;
  }

  // 9. Validate status
  let normalizedStatus = "ACTIVE";
  if (!isBlank(status)) {
    if (typeof status !== "string") {
      throw httpError(`Invalid status. Allowed values are: ${ALLOWED_STATUS_VALUES.join(", ")}`);
    }
    const upperStatus = status.trim().toUpperCase();
    if (!ALLOWED_STATUS_VALUES.includes(upperStatus)) {
      throw httpError(`Invalid status. Allowed values are: ${ALLOWED_STATUS_VALUES.join(", ")}`);
    }
    normalizedStatus = upperStatus;
  }

  // 10. Validate download permission (defaults to allowed)
  let normalizedAllowDownload = true;
  if (!isBlank(allowDownload)) {
    normalizedAllowDownload = normalizeBoolean(allowDownload, "allowDownload");
  }

  // 11. Validate optional numeric fields
  let normalizedDurationSecs = null;
  if (!isBlank(durationSecs)) {
    const num = Number(durationSecs);
    if (!Number.isInteger(num) || num < 0) {
      throw httpError("durationSecs must be a non-negative integer");
    }
    normalizedDurationSecs = num;
  }

  let normalizedPageCount = null;
  if (!isBlank(pageCount)) {
    const num = Number(pageCount);
    if (!Number.isInteger(num) || num < 1) {
      throw httpError("pageCount must be a positive integer (at least 1)");
    }
    normalizedPageCount = num;
  }

  let normalizedVersion = 1;
  if (!isBlank(version)) {
    const num = Number(version);
    if (!Number.isInteger(num) || num < 1) {
      throw httpError("version must be a positive integer (at least 1)");
    }
    normalizedVersion = num;
  }

  // 11b. Validate the optional course week. Its fit against the course's own
  //      durationWeeks is checked in step 15, once the course is known.
  const normalizedWeekNumber = normalizeWeekNumber(weekNumber);

  // 12. Validate optional deadlineAt
  let normalizedDeadlineAt = null;
  if (!isBlank(deadlineAt)) {
    const parsedDate = new Date(deadlineAt);
    if (isNaN(parsedDate.getTime())) {
      throw httpError("deadlineAt must be a valid date");
    }
    normalizedDeadlineAt = parsedDate;
  }

  // 13. Content validation happens before any network call, so an invalid
  //     request never leaves an orphaned object behind in R2.
  let normalizedTextContent = null;
  if (upperMaterialType === "TEXT") {
    normalizedTextContent = normalizeTextContent(textContent);
  } else if (upperMaterialType === "LINK") {
    normalizeExternalUrl(fileUrl);
  } else if (!file || !file.buffer) {
    throw httpError(`File is required for ${upperMaterialType} material`);
  } else {
    assertFileMatchesType(upperMaterialType, file);
  }

  // 14. Verify Module and Batch existence in DB
  const [moduleRecord, ...batchRecords] = await Promise.all([
    materialRepository.getModuleById(numericModuleId),
    ...targetBatchIds.map((id) => materialRepository.getBatchById(id)),
  ]);

  if (!moduleRecord) {
    throw httpError("Module not found", 404);
  }

  if (batchRecords.some((b) => !b)) {
    throw httpError("Batch not found", 404);
  }
  const batchRecord = batchRecords[0];

  // 15. Cross-relation validation: Module and every Batch must belong to the same Course
  if (batchRecords.some((b) => b.courseId !== moduleRecord.courseId)) {
    throw httpError(
      targetBatchIds.length > 1
        ? "Every selected batch must belong to the module's course"
        : "Module and Batch belong to different courses and cannot be linked"
    );
  }

  // 15b. A week only means something relative to its course's length.
  if (normalizedWeekNumber !== null) {
    const courseRecord = await materialRepository.getCourseById(batchRecord.courseId);
    assertWeekFitsCourse(normalizedWeekNumber, courseRecord);
  }

  // 16. Materialise the content
  let finalFileUrl = null;
  let uploadedKey = null;
  let finalFileName = null;
  let finalFileSizeBytes = null;
  let finalMimeType = null;

  if (upperMaterialType === "LINK") {
    finalFileUrl = normalizeExternalUrl(fileUrl);
  } else if (upperMaterialType === "TEXT") {
    const generated = await renderAndStoreSummaryPdf({
      title: normalizedTitle,
      textContent: normalizedTextContent,
      category: normalizedCategory,
    });
    finalFileUrl = generated.fileUrl;
    uploadedKey = generated.key;
    finalFileName = generated.fileName;
    finalFileSizeBytes = generated.fileSizeBytes;
    finalMimeType = generated.mimeType;
  } else {
    const uploadResult = await storageService.uploadFile({
      buffer: file.buffer,
      originalname: file.originalname,
      mimetype: file.mimetype,
      folder: R2_MATERIAL_FOLDER,
    });

    finalFileUrl = uploadResult.fileUrl;
    uploadedKey = uploadResult.key;
    finalFileName = file.originalname || null;
    finalFileSizeBytes = file.size || file.buffer.length || null;
    finalMimeType = file.mimetype || null;
  }

  // 17. Persist in database (with R2 cleanup on failure)
  try {
    const materialPayload = {
      moduleId: numericModuleId,
      category: normalizedCategory,
      materialType: upperMaterialType,
      weekNumber: normalizedWeekNumber,
      title: normalizedTitle,
      description: normalizedDescription,
      fileUrl: finalFileUrl,
      fileName: finalFileName,
      fileSizeBytes: finalFileSizeBytes,
      mimeType: finalMimeType,
      textContent: normalizedTextContent,
      allowDownload: normalizedAllowDownload,
      durationSecs: normalizedDurationSecs,
      pageCount: normalizedPageCount,
      version: normalizedVersion,
      visibility: normalizedVisibility,
      deadlineAt: normalizedDeadlineAt,
      uploadedBy: numericUploaderId,
      status: normalizedStatus,
      audienceTeams: normalizedAudienceTeams,
    };

    if (targetBatchIds.length === 1) {
      return await materialRepository.createMaterial({ ...materialPayload, batchId: targetBatchIds[0] });
    }

    // Course-wide upload: one copy per batch, sharing the stored file. The first
    // copy is returned as before; batchCopies lists all of them.
    const copies = await materialRepository.createMaterialsForBatches(materialPayload, targetBatchIds);
    return { ...copies[0], batchCopies: copies };
  } catch (dbError) {
    // If database insertion fails and we uploaded an R2 file, clean it up
    if (uploadedKey) {
      await storageService.deleteFile(uploadedKey);
    }
    throw dbError;
  }
}

const ALLOWED_SORT_FIELDS = [
  "uploadedAt",
  "title",
  "deadlineAt",
  "version",
  "materialType",
  "category",
  "weekNumber",
];
const ALLOWED_SORT_ORDERS = ["asc", "desc"];

/**
 * Retrieve materials matching query filters and sorting (LMS-MAT-03)
 * @param {object} queryParams
 * @returns {Promise<{ materials: Array<object>, pagination: object }>}
 */
async function getMaterials(queryParams = {}, scope = {}) {
  const {
    page,
    limit,
    search,
    courseId,
    moduleId,
    batchId,
    weekNumber,
    category,
    materialType,
    visibility,
    status,
    allowDownload,
    uploadedBy,
    uploadedFrom,
    uploadedTo,
    deadlineFrom,
    deadlineTo,
    sortBy,
    sortOrder,
  } = queryParams;

  // Validate pagination parameters
  let normalizedPage = 1;
  if (page !== undefined && page !== null) {
    if (typeof page !== "number" && typeof page !== "string") {
      throw httpError("Invalid page parameter. Must be a positive integer");
    }
    if (typeof page === "string" && page.trim() === "") {
      throw httpError("Invalid page parameter. Must be a positive integer");
    }
    const num = Number(page);
    if (!Number.isInteger(num) || num <= 0) {
      throw httpError("Invalid page parameter. Must be a positive integer");
    }
    normalizedPage = num;
  }

  let normalizedLimit = 20;
  if (limit !== undefined && limit !== null) {
    if (typeof limit !== "number" && typeof limit !== "string") {
      throw httpError("Invalid limit parameter. Must be a positive integer");
    }
    if (typeof limit === "string" && limit.trim() === "") {
      throw httpError("Invalid limit parameter. Must be a positive integer");
    }
    const num = Number(limit);
    if (!Number.isInteger(num) || num <= 0) {
      throw httpError("Invalid limit parameter. Must be a positive integer");
    }
    if (num > 100) {
      throw httpError("Invalid limit parameter. Maximum allowed limit is 100");
    }
    normalizedLimit = num;
  }

  const where = {};

  // 1. Search by title (case-insensitive)
  if (!isBlank(search)) {
    if (typeof search !== "string") {
      throw httpError("search query must be a string");
    }
    const trimmedSearch = search.trim();
    if (trimmedSearch.length > 0) {
      where.title = {
        contains: trimmedSearch,
        mode: "insensitive",
      };
    }
  }

  // 1b. Filter by courseId, resolved through the batch relation.
  //
  //     A material has no courseId column of its own: it reaches a course via
  //     its batch and via its module. createMaterial and updateMaterial both
  //     refuse to link a module and a batch from different courses, so the two
  //     paths always agree and the batch relation is the deterministic one to
  //     filter on. Combining courseId with batchId narrows rather than
  //     conflicts: the batch must match and belong to that course.
  if (!isBlank(courseId)) {
    const num = Number(courseId);
    if (!Number.isInteger(num) || num <= 0) {
      throw httpError("Invalid courseId. Must be a positive integer");
    }
    where.batch = { courseId: num };
  }

  // 2. Filter by moduleId
  if (!isBlank(moduleId)) {
    const num = Number(moduleId);
    if (!Number.isInteger(num) || num <= 0) {
      throw httpError("Invalid moduleId. Must be a positive integer");
    }
    where.moduleId = num;
  }

  // 3. Filter by batchId
  if (!isBlank(batchId)) {
    const num = Number(batchId);
    if (!Number.isInteger(num) || num <= 0) {
      throw httpError("Invalid batchId. Must be a positive integer");
    }
    where.batchId = num;
  }

  // 3b. A lecturer sees only the batches they teach (scope.batchIds)
  if (Array.isArray(scope.batchIds)) {
    if (where.batchId !== undefined) {
      if (!scope.batchIds.includes(where.batchId)) where.batchId = { in: [] };
    } else {
      where.batchId = { in: scope.batchIds };
    }
  }

  // 4. Filter by category
  if (!isBlank(category)) {
    where.category = normalizeCategory(category);
  }

  // 5. Filter by materialType. Without one, the query is still pinned to the
  //    types this module owns so Recordings rows can never leak in.
  if (!isBlank(materialType)) {
    where.materialType = normalizeMaterialType(materialType);
  } else {
    where.materialType = {
      in: ALLOWED_MATERIAL_TYPES,
    };
  }

  // 6. Filter by visibility
  if (!isBlank(visibility)) {
    if (typeof visibility !== "string") {
      throw httpError(
        `Invalid visibility filter. Allowed values are: ${ALLOWED_VISIBILITY_VALUES.join(", ")}`
      );
    }
    const upperVis = visibility.trim().toUpperCase();
    if (!ALLOWED_VISIBILITY_VALUES.includes(upperVis)) {
      throw httpError(
        `Invalid visibility filter. Allowed values are: ${ALLOWED_VISIBILITY_VALUES.join(", ")}`
      );
    }
    where.visibility = upperVis;
  }

  // 7. Filter by status
  if (!isBlank(status)) {
    if (typeof status !== "string") {
      throw httpError(
        `Invalid status filter. Allowed values are: ${ALLOWED_STATUS_VALUES.join(", ")}`
      );
    }
    const upperStatus = status.trim().toUpperCase();
    if (!ALLOWED_STATUS_VALUES.includes(upperStatus)) {
      throw httpError(
        `Invalid status filter. Allowed values are: ${ALLOWED_STATUS_VALUES.join(", ")}`
      );
    }
    where.status = upperStatus;
  }

  // 8. Filter by student download permission
  if (!isBlank(allowDownload)) {
    where.allowDownload = normalizeBoolean(allowDownload, "allowDownload filter");
  }

  // 9. Filter by uploadedBy
  if (!isBlank(uploadedBy)) {
    const num = Number(uploadedBy);
    if (!Number.isInteger(num) || num <= 0) {
      throw httpError("Invalid uploadedBy. Must be a positive integer");
    }
    where.uploadedBy = num;
  }

  // 10. Filter by uploaded date range
  if (!isBlank(uploadedFrom) || !isBlank(uploadedTo)) {
    const dateFilter = {};
    if (!isBlank(uploadedFrom)) {
      const fromDate = new Date(uploadedFrom);
      if (isNaN(fromDate.getTime())) {
        throw httpError("uploadedFrom must be a valid date");
      }
      dateFilter.gte = fromDate;
    }
    if (!isBlank(uploadedTo)) {
      const toDate = new Date(uploadedTo);
      if (isNaN(toDate.getTime())) {
        throw httpError("uploadedTo must be a valid date");
      }
      dateFilter.lte = toDate;
    }
    if (dateFilter.gte && dateFilter.lte && dateFilter.gte > dateFilter.lte) {
      throw httpError("uploadedFrom cannot be after uploadedTo");
    }
    where.uploadedAt = dateFilter;
  }

  // 10b. Filter by course week. "none" selects the materials that were never
  //      filed against a week, which is how an administrator finds them again.
  if (!isBlank(weekNumber)) {
    if (String(weekNumber).toLowerCase() === "none") {
      where.weekNumber = null;
    } else {
      const num = Number(weekNumber);
      if (!Number.isInteger(num) || num < 1 || num > MAX_WEEK_NUMBER) {
        throw httpError(
          `Invalid weekNumber. Must be an integer between 1 and ${MAX_WEEK_NUMBER}, or "none"`
        );
      }
      where.weekNumber = num;
    }
  }

  // 11. Filter by deadline date range
  if (!isBlank(deadlineFrom) || !isBlank(deadlineTo)) {
    const deadlineFilter = {};
    if (!isBlank(deadlineFrom)) {
      const fromDate = new Date(deadlineFrom);
      if (isNaN(fromDate.getTime())) {
        throw httpError("deadlineFrom must be a valid date");
      }
      deadlineFilter.gte = fromDate;
    }
    if (!isBlank(deadlineTo)) {
      const toDate = new Date(deadlineTo);
      if (isNaN(toDate.getTime())) {
        throw httpError("deadlineTo must be a valid date");
      }
      deadlineFilter.lte = toDate;
    }
    if (deadlineFilter.gte && deadlineFilter.lte && deadlineFilter.gte > deadlineFilter.lte) {
      throw httpError("deadlineFrom cannot be after deadlineTo");
    }
    where.deadlineAt = deadlineFilter;
  }

  // 12. Sorting
  let normalizedSortBy = "uploadedAt";
  if (!isBlank(sortBy)) {
    if (!ALLOWED_SORT_FIELDS.includes(sortBy)) {
      throw httpError(
        `Invalid sortBy parameter. Allowed values are: ${ALLOWED_SORT_FIELDS.join(", ")}`
      );
    }
    normalizedSortBy = sortBy;
  }

  let normalizedSortOrder = "desc";
  if (!isBlank(sortOrder)) {
    const lowerOrder = String(sortOrder).toLowerCase();
    if (!ALLOWED_SORT_ORDERS.includes(lowerOrder)) {
      throw httpError(
        `Invalid sortOrder parameter. Allowed values are: ${ALLOWED_SORT_ORDERS.join(", ")}`
      );
    }
    normalizedSortOrder = lowerOrder;
  }

  const orderBy = {
    [normalizedSortBy]: normalizedSortOrder,
  };

  const skip = (normalizedPage - 1) * normalizedLimit;
  const take = normalizedLimit;

  const { total, materials } = await materialRepository.getMaterials({
    where,
    orderBy,
    skip,
    take,
  });

  const totalPages = Math.ceil(total / normalizedLimit) || 0;

  return {
    materials,
    pagination: {
      page: normalizedPage,
      limit: normalizedLimit,
      total,
      totalPages,
    },
  };
}

/**
 * Fetch a material by ID, refusing IDs that belong to the Recordings module.
 * @param {string|number} materialIdParam
 * @returns {Promise<object>}
 */
async function findOwnedMaterialOrThrow(materialIdParam) {
  if (
    isBlank(materialIdParam) ||
    !Number.isInteger(Number(materialIdParam)) ||
    Number(materialIdParam) <= 0
  ) {
    throw httpError("Invalid material ID. Must be a positive integer");
  }

  const material = await materialRepository.getMaterialById(Number(materialIdParam));

  if (!material) {
    throw httpError("Material not found", 404);
  }

  if (material.materialType === "VIDEO") {
    throw httpError(VIDEO_DISALLOWED_MESSAGE);
  }

  return material;
}

/**
 * Retrieve a single material by ID (LMS-MAT-03)
 * @param {string|number} materialIdParam
 * @returns {Promise<object>}
 */
async function getMaterialById(materialIdParam) {
  return await findOwnedMaterialOrThrow(materialIdParam);
}

/**
 * Retrieve material file/URL for download (LMS-MAT-03)
 *
 * `allowDownload` is an instruction to learners, not to staff: an administrator
 * always keeps access so they can verify what they published.
 *
 * @param {string|number} materialIdParam
 * @param {object} [requester]       Authenticated user ({ role })
 * @returns {Promise<object>}
 */
async function getMaterialForDownload(materialIdParam, requester = null) {
  const material = await findOwnedMaterialOrThrow(materialIdParam);

  if (
    !material.fileUrl ||
    typeof material.fileUrl !== "string" ||
    material.fileUrl.trim().length === 0
  ) {
    throw httpError("Material does not have an associated file or URL");
  }

  const requesterRole =
    requester && typeof requester.role === "string" ? requester.role.toUpperCase() : null;
  const isStaff = requesterRole === "ADMIN" || requesterRole === "INSTRUCTOR";

  if (!isStaff && material.allowDownload === false) {
    throw httpError("Downloading this material has been disabled by the administrator", 403);
  }

  if (!isStaff) {
    if (material.status !== "ACTIVE" || material.visibility !== "VISIBLE") {
      throw httpError("This material is not available", 403);
    }
    if (material.deadlineAt && new Date(material.deadlineAt) < new Date()) {
      throw httpError("The access deadline for this material has passed", 403);
    }
  }

  return material;
}

/**
 * Resolve the URL a browser should actually be sent to for a material.
 *
 * External links are returned untouched; R2-managed objects are handed out as a
 * short-lived presigned URL because the bucket is private.
 *
 * @param {object} material
 * @returns {Promise<string>}
 */
async function resolveDownloadUrl(material) {
  if (material.materialType === "LINK") {
    return material.fileUrl;
  }

  const key = storageService.extractKeyFromUrl(material.fileUrl);
  if (!key) {
    // Not an object this application manages (legacy row, absolute public URL)
    return material.fileUrl;
  }

  return await storageService.getSignedDownloadUrl({
    key,
    downloadFileName: material.fileName || undefined,
    inline: material.materialType === "IMAGE",
  });
}

/**
 * Update an existing LectureMaterial (LMS-MAT-04)
 * @param {string|number} materialIdParam
 * @param {object} updateData
 * @param {Express.Multer.File} [replacementFile]
 * @returns {Promise<object>}
 */
async function updateMaterial(materialIdParam, updateData = {}, replacementFile = null) {
  const existingMaterial = await findOwnedMaterialOrThrow(materialIdParam);
  const numericMaterialId = existingMaterial.materialId;

  if (!updateData || typeof updateData !== "object") {
    throw httpError("Invalid request body");
  }

  const {
    moduleId,
    batchId,
    category,
    materialType,
    weekNumber,
    title,
    description,
    fileUrl,
    textContent,
    allowDownload,
    durationSecs,
    pageCount,
    version,
    visibility,
    deadlineAt,
    status,
    audienceTeams,
  } = updateData;

  const dataToUpdate = {};

  // 0. Audience. An empty value means every student of the batch.
  if (audienceTeams !== undefined) {
    dataToUpdate.audienceTeams = normalizeAudienceTeams(audienceTeams);
  }

  // 1. Title
  if (title !== undefined) {
    if (title === null || typeof title !== "string" || title.trim().length === 0) {
      throw httpError("Title cannot be empty");
    }
    dataToUpdate.title = title.trim();
  }
  const effectiveTitle = dataToUpdate.title || existingMaterial.title;

  // 2. Description
  if (description !== undefined) {
    if (description === null || description === "") {
      dataToUpdate.description = null;
    } else if (typeof description !== "string") {
      throw httpError("description must be a string");
    } else {
      dataToUpdate.description = description.trim() || null;
    }
  }

  // 3. materialType (VIDEO rejected)
  let effectiveMaterialType = existingMaterial.materialType;
  if (!isBlank(materialType)) {
    effectiveMaterialType = normalizeMaterialType(materialType);
    dataToUpdate.materialType = effectiveMaterialType;
  }

  // 4. category, validated against the effective type
  let effectiveCategory = existingMaterial.category || "OTHER";
  if (!isBlank(category)) {
    effectiveCategory = normalizeCategory(category);
    dataToUpdate.category = effectiveCategory;
  }
  assertCategoryAllowsType(effectiveCategory, effectiveMaterialType);

  // 5. visibility
  if (!isBlank(visibility)) {
    if (typeof visibility !== "string") {
      throw httpError(
        `Invalid visibility. Allowed values are: ${ALLOWED_VISIBILITY_VALUES.join(", ")}`
      );
    }
    const upperVis = visibility.trim().toUpperCase();
    if (!ALLOWED_VISIBILITY_VALUES.includes(upperVis)) {
      throw httpError(
        `Invalid visibility. Allowed values are: ${ALLOWED_VISIBILITY_VALUES.join(", ")}`
      );
    }
    dataToUpdate.visibility = upperVis;
  }

  // 6. status
  if (!isBlank(status)) {
    if (typeof status !== "string") {
      throw httpError(`Invalid status. Allowed values are: ${ALLOWED_STATUS_VALUES.join(", ")}`);
    }
    const upperStatus = status.trim().toUpperCase();
    if (!ALLOWED_STATUS_VALUES.includes(upperStatus)) {
      throw httpError(`Invalid status. Allowed values are: ${ALLOWED_STATUS_VALUES.join(", ")}`);
    }
    dataToUpdate.status = upperStatus;
  }

  // 7. allowDownload
  if (!isBlank(allowDownload)) {
    dataToUpdate.allowDownload = normalizeBoolean(allowDownload, "allowDownload");
  }

  // 8. Numeric fields
  if (durationSecs !== undefined) {
    if (durationSecs === null || durationSecs === "") {
      dataToUpdate.durationSecs = null;
    } else {
      const num = Number(durationSecs);
      if (!Number.isInteger(num) || num < 0) {
        throw httpError("durationSecs must be a non-negative integer");
      }
      dataToUpdate.durationSecs = num;
    }
  }

  if (pageCount !== undefined) {
    if (pageCount === null || pageCount === "") {
      dataToUpdate.pageCount = null;
    } else {
      const num = Number(pageCount);
      if (!Number.isInteger(num) || num < 1) {
        throw httpError("pageCount must be a positive integer (at least 1)");
      }
      dataToUpdate.pageCount = num;
    }
  }

  if (version !== undefined) {
    if (version === null || version === "") {
      dataToUpdate.version = 1;
    } else {
      const num = Number(version);
      if (!Number.isInteger(num) || num < 1) {
        throw httpError("version must be a positive integer (at least 1)");
      }
      dataToUpdate.version = num;
    }
  }

  // 9. deadlineAt
  if (deadlineAt !== undefined) {
    if (deadlineAt === null || deadlineAt === "") {
      dataToUpdate.deadlineAt = null;
    } else {
      const parsedDate = new Date(deadlineAt);
      if (isNaN(parsedDate.getTime())) {
        throw httpError("deadlineAt must be a valid date");
      }
      dataToUpdate.deadlineAt = parsedDate;
    }
  }

  // 10. Effective Module and Batch validation
  let effectiveModuleId = existingMaterial.moduleId;
  let effectiveBatchId = existingMaterial.batchId;

  if (!isBlank(moduleId)) {
    const num = Number(moduleId);
    if (!Number.isInteger(num) || num <= 0) {
      throw httpError("Invalid moduleId. Must be a positive integer");
    }
    dataToUpdate.moduleId = num;
    effectiveModuleId = num;
  }

  if (!isBlank(batchId)) {
    const num = Number(batchId);
    if (!Number.isInteger(num) || num <= 0) {
      throw httpError("Invalid batchId. Must be a positive integer");
    }
    dataToUpdate.batchId = num;
    effectiveBatchId = num;
  }

  if (dataToUpdate.moduleId !== undefined || dataToUpdate.batchId !== undefined) {
    const [moduleRecord, batchRecord] = await Promise.all([
      materialRepository.getModuleById(effectiveModuleId),
      materialRepository.getBatchById(effectiveBatchId),
    ]);

    if (!moduleRecord) {
      throw httpError("Module not found", 404);
    }

    if (!batchRecord) {
      throw httpError("Batch not found", 404);
    }

    if (moduleRecord.courseId !== batchRecord.courseId) {
      throw httpError("Module and Batch belong to different courses and cannot be linked");
    }
  }

  // 10b. weekNumber. An explicit null or empty string unfiles the material from
  //      its week rather than being ignored, so a mistake can be undone.
  if (weekNumber !== undefined) {
    dataToUpdate.weekNumber =
      weekNumber === null || weekNumber === "" ? null : normalizeWeekNumber(weekNumber);
  }

  const effectiveWeekNumber =
    dataToUpdate.weekNumber !== undefined
      ? dataToUpdate.weekNumber
      : existingMaterial.weekNumber ?? null;

  // Re-check the week whenever it moved or the batch under it did.
  if (
    effectiveWeekNumber !== null &&
    (dataToUpdate.weekNumber !== undefined || dataToUpdate.batchId !== undefined)
  ) {
    const batchRecord = await materialRepository.getBatchById(effectiveBatchId);
    if (!batchRecord) {
      throw httpError("Batch not found", 404);
    }
    const courseRecord = await materialRepository.getCourseById(batchRecord.courseId);
    assertWeekFitsCourse(effectiveWeekNumber, courseRecord);
  }

  // 11. Content handling per effective type
  const typeChanged = effectiveMaterialType !== existingMaterial.materialType;
  let newUploadedKey = null;

  if (effectiveMaterialType === "LINK") {
    if (replacementFile) {
      throw httpError("File upload is not supported for LINK material");
    }

    if (fileUrl !== undefined) {
      dataToUpdate.fileUrl = normalizeExternalUrl(fileUrl);
    } else if (typeChanged) {
      throw httpError("A valid URL (fileUrl) is required when converting to LINK material");
    }

    if (typeChanged) {
      dataToUpdate.fileName = null;
      dataToUpdate.fileSizeBytes = null;
      dataToUpdate.mimeType = null;
      dataToUpdate.textContent = null;
    }
  } else if (effectiveMaterialType === "TEXT") {
    if (replacementFile) {
      throw httpError("File upload is not supported for TEXT material. Provide textContent instead");
    }

    let effectiveTextContent = existingMaterial.textContent;
    if (textContent !== undefined) {
      effectiveTextContent = normalizeTextContent(textContent);
    } else if (typeChanged) {
      throw httpError("Summary text (textContent) is required when converting to TEXT material");
    }

    // Regenerate when the summary body changed, when the material has just
    // become a TEXT material, or when the title printed on the PDF changed.
    const titleChanged = dataToUpdate.title !== undefined && dataToUpdate.title !== existingMaterial.title;
    const bodyChanged = textContent !== undefined && effectiveTextContent !== existingMaterial.textContent;

    if (typeChanged || bodyChanged || titleChanged) {
      const generated = await renderAndStoreSummaryPdf({
        title: effectiveTitle,
        textContent: effectiveTextContent,
        category: effectiveCategory,
      });
      newUploadedKey = generated.key;
      dataToUpdate.fileUrl = generated.fileUrl;
      dataToUpdate.fileName = generated.fileName;
      dataToUpdate.fileSizeBytes = generated.fileSizeBytes;
      dataToUpdate.mimeType = generated.mimeType;
    }

    dataToUpdate.textContent = effectiveTextContent;
  } else {
    // PDF, DOCUMENT, IMAGE
    if (replacementFile && replacementFile.buffer) {
      assertFileMatchesType(effectiveMaterialType, replacementFile);

      const uploadResult = await storageService.uploadFile({
        buffer: replacementFile.buffer,
        originalname: replacementFile.originalname,
        mimetype: replacementFile.mimetype,
        folder: R2_MATERIAL_FOLDER,
      });

      newUploadedKey = uploadResult.key;
      dataToUpdate.fileUrl = uploadResult.fileUrl;
      dataToUpdate.fileName = replacementFile.originalname || null;
      dataToUpdate.fileSizeBytes = replacementFile.size || replacementFile.buffer.length || null;
      dataToUpdate.mimeType = replacementFile.mimetype || null;
      dataToUpdate.textContent = null;
    } else if (typeChanged) {
      // Converting into a file-backed type always needs the new file: the old
      // content is a link, a generated PDF, or a file of the wrong format.
      throw httpError(`File is required when converting material type to ${effectiveMaterialType}`);
    }
  }

  // 12. Perform Database Update & Coordinate Cleanup/Rollback
  const oldObjectIsManaged =
    existingMaterial.materialType !== "LINK" && Boolean(existingMaterial.fileUrl);

  try {
    const updatedRecord = await materialRepository.updateMaterial(numericMaterialId, dataToUpdate);

    // The previous R2 object is only removed once the row that referenced it is
    // gone, so a failed update can never leave a row pointing at a deleted file.
    const replacedContent = newUploadedKey !== null;
    const convertedToLink = effectiveMaterialType === "LINK" && typeChanged;

    if (oldObjectIsManaged && (replacedContent || convertedToLink)) {
      const oldKey = storageService.extractKeyFromUrl(existingMaterial.fileUrl);
      // Copies in other batches may still share the old file
      const stillShared =
        (await materialRepository.countOtherMaterialsUsingFile(existingMaterial.fileUrl, numericMaterialId)) > 0;
      if (oldKey && oldKey !== newUploadedKey && !stillShared) {
        await storageService.deleteFile(oldKey);
      }
    }

    return updatedRecord;
  } catch (dbError) {
    // If DB update failed and we uploaded a new file to R2, rollback by deleting new file
    if (newUploadedKey) {
      await storageService.deleteFile(newUploadedKey);
    }
    throw dbError;
  }
}

/**
 * Delete a material record from database and Cloudflare R2 (LMS-MAT-05)
 * @param {string|number} materialIdParam
 * @returns {Promise<object>}
 */
async function deleteMaterial(materialIdParam) {
  // 1. Validate materialIdParam
  if (
    isBlank(materialIdParam) ||
    !Number.isInteger(Number(materialIdParam)) ||
    Number(materialIdParam) <= 0
  ) {
    throw httpError("Invalid material ID. Must be a positive integer");
  }
  const numericMaterialId = Number(materialIdParam);

  // 2. Fetch material with dependency counts
  const materialWithCounts =
    await materialRepository.getMaterialWithDependencyCounts(numericMaterialId);
  if (!materialWithCounts) {
    throw httpError("Material not found", 404);
  }

  if (materialWithCounts.materialType === "VIDEO") {
    throw httpError(VIDEO_DISALLOWED_MESSAGE);
  }

  // 3. Relational integrity check: check materialProgress dependencies
  if (materialWithCounts._count && materialWithCounts._count.materialProgress > 0) {
    throw httpError(
      `Cannot delete material: dependent student progress records exist (${materialWithCounts._count.materialProgress} record(s)). Please remove or archive them first.`,
      409
    );
  }

  // 4. Determine if an R2 object should be deleted after DB delete
  let r2KeyToDelete = null;
  if (materialWithCounts.materialType !== "LINK" && materialWithCounts.fileUrl) {
    r2KeyToDelete = storageService.extractKeyFromUrl(materialWithCounts.fileUrl);
  }

  // 5. Delete database record
  const deletedMaterial = await materialRepository.deleteMaterial(numericMaterialId);

  // 6. Delete managed R2 storage object only after successful database deletion,
  //    and only when no copy of this material in another batch still uses it
  if (r2KeyToDelete) {
    const stillShared =
      (await materialRepository.countOtherMaterialsUsingFile(materialWithCounts.fileUrl, numericMaterialId)) > 0;
    if (!stillShared) {
      await storageService.deleteFile(r2KeyToDelete);
    }
  }

  return deletedMaterial;
}

/**
 * Validate and create multiple LectureMaterials in bulk (bulk upload)
 * @param {Array<object>|object} inputData Array of item payloads or object containing items array
 * @param {Array<Express.Multer.File>} [files] Uploaded files from multer
 * @param {number} uploaderId
 * @returns {Promise<Array<object>>}
 */
async function createMaterialsBulk(inputData, files = [], uploaderId) {
  let items = [];
  if (Array.isArray(inputData)) {
    items = inputData;
  } else if (inputData && typeof inputData === "object" && Array.isArray(inputData.items)) {
    items = inputData.items;
  } else if (inputData && typeof inputData === "object" && typeof inputData.items === "string") {
    try {
      items = JSON.parse(inputData.items);
    } catch {
      items = [inputData];
    }
  } else if (inputData && typeof inputData === "object") {
    items = [inputData];
  }

  if (!items || items.length === 0) {
    throw httpError("At least one material item is required for bulk creation");
  }

  const results = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const file = files && (files[i] || files.find((f) => f.fieldname === `file_${i}` || f.fieldname === "files"));
    const created = await createMaterial(item, file, uploaderId);
    if (Array.isArray(created.batchCopies)) {
      results.push(...created.batchCopies);
    } else {
      results.push(created);
    }
  }

  return results;
}

module.exports = {
  createMaterial,
  createMaterialsBulk,
  getMaterials,
  getMaterialById,
  getMaterialForDownload,
  resolveDownloadUrl,
  updateMaterial,
  deleteMaterial,
  ALLOWED_MATERIAL_TYPES,
  ALLOWED_CATEGORIES,
  CATEGORY_ALLOWED_TYPES,
  CATEGORY_LABELS,
  VIDEO_DISALLOWED_MESSAGE,
  ALLOWED_VISIBILITY_VALUES,
  ALLOWED_STATUS_VALUES,
  ALLOWED_DOCUMENT_MIMES,
  ALLOWED_IMAGE_MIMES,
  ALLOWED_SORT_FIELDS,
  ALLOWED_SORT_ORDERS,
};
