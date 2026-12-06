const prisma = require("../config/db");
const studentMaterialRepository = require("../repositories/studentMaterial.repository");
const storageService = require("./storage.service");
const paymentAccessService = require("./paymentAccess.service");

/**
 * Course materials as a student sees them (LMS-MAT-06).
 *
 * Read-only. A student reaches a material through an enrollment in its batch;
 * nothing here accepts student input beyond recording that a material was
 * opened. Raw storage URLs are never returned: managed files are fetched
 * through the authorized download route so a copied link cannot bypass the
 * enrollment, deadline and payment checks.
 */

const ALLOWED_CATEGORIES = [
  "SHORT_NOTE",
  "SUMMARY",
  "LECTURE_MATERIAL",
  "GUIDELINE",
  "OTHER",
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
 * The student a request is for: always the signed-in student. An administrator
 * may look through one student's eyes with ?student_id=, matching the behaviour
 * of the recordings endpoints. A request is never defaulted to another student.
 *
 * @param {object} req
 * @returns {Promise<object|null>}
 */
async function resolveStudentFromReq(req) {
  const user = req.user;
  if (!user) return null;

  let where = null;
  if (user.role === "STUDENT") {
    where = user.studentId
      ? { studentId: Number(user.studentId) }
      : { userId: Number(user.userId) };
  } else if (
    user.role === "ADMIN" &&
    Number.isInteger(Number(req.query?.student_id)) &&
    Number(req.query.student_id) > 0
  ) {
    where = { studentId: Number(req.query.student_id) };
  }
  if (!where) return null;

  return await prisma.student.findUnique({ where });
}

/**
 * Shape one material for the student view.
 *
 * fileUrl is emitted only for LINK, whose target is an external address the
 * student may follow directly. Managed objects expose a downloadPath instead,
 * and only when downloading is permitted.
 *
 * A payment-locked material still appears, so the student can see what is
 * waiting and why, but it carries no content of any kind: no download path, no
 * external address, no note body. Withholding only the download would leave
 * LINK and TEXT materials readable, which is the whole material for those two
 * formats. Every content field is gated on one flag below rather than each
 * deciding for itself, so a field added later cannot quietly escape the lock.
 *
 * @param {object} material
 * @param {object|null} progress
 * @param {boolean} isPaymentLocked
 * @returns {object}
 */
function formatMaterial(material, progress, isPaymentLocked) {
  const canDownload = material.allowDownload !== false && !isPaymentLocked;
  // The single gate: nothing a student could read, open or fetch passes this
  // when a payment is outstanding.
  const canReachContent = !isPaymentLocked;

  return {
    materialId: material.materialId,
    title: material.title,
    description: material.description,
    category: material.category,
    materialType: material.materialType,
    // null when the material was never filed against a week; the UI groups
    // those separately rather than guessing a week for them.
    weekNumber: material.weekNumber ?? null,
    fileName: material.fileName,
    fileSizeBytes: material.fileSizeBytes,
    mimeType: material.mimeType,
    pageCount: material.pageCount,
    uploadedAt: material.uploadedAt,
    deadlineAt: material.deadlineAt,
    allowDownload: canDownload,
    // TEXT materials carry their body inline so the student can read them
    // without a download. The body IS the material, so it is withheld while
    // the account is locked.
    textContent:
      material.materialType === "TEXT" && canReachContent ? material.textContent : null,
    // External links are safe to hand over once paid; managed objects never are.
    externalUrl: material.materialType === "LINK" && canReachContent ? material.fileUrl : null,
    downloadPath:
      material.materialType === "LINK" || !canDownload
        ? null
        : `/api/students/materials/${material.materialId}/download`,
    /** PDFs and images open in the LMS viewer, even when download is switched off */
    viewPath: VIEWABLE_TYPES.includes(material.materialType) && material.fileUrl ? `/api/students/materials/${material.materialId}/view` : null,
    isPaymentLocked,
    module: material.module
      ? {
          moduleId: material.module.moduleId,
          moduleName: material.module.moduleName,
          moduleOrder: material.module.moduleOrder,
        }
      : null,
    course: material.batch?.course
      ? {
          courseId: material.batch.course.courseId,
          courseName: material.batch.course.courseName,
        }
      : null,
    batch: material.batch
      ? { batchId: material.batch.batchId, batchName: material.batch.batchName }
      : null,
    isCompleted: progress ? Boolean(progress.isCompleted) : false,
    lastPage: progress ? progress.lastPage : null,
  };
}

/**
 * The materials a student may open, paginated and filterable.
 *
 * @param {object} req
 * @returns {Promise<object>}
 */
async function listMaterials(req) {
  const student = await resolveStudentFromReq(req);
  if (!student) {
    throw httpError("A student account is required to view materials", 403);
  }
  const studentId = student.studentId;

  const { page, limit, search, courseId, moduleId, batchId, weekNumber, category, materialType } =
    req.query || {};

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

  const enrollments = await studentMaterialRepository.accessibleEnrollments(studentId);
  const batchIds = enrollments.map((e) => e.batchId);
  if (batchIds.length === 0) {
    return {
      materials: [],
      courses: [],
      weeks: [],
      pagination: { page: normalizedPage, limit: normalizedLimit, total: 0, totalPages: 0 },
    };
  }

  const where = studentMaterialRepository.studentVisibleWhere(enrollments, new Date());

  if (!isBlank(search) && typeof search === "string" && search.trim() !== "") {
    where.title = { contains: search.trim(), mode: "insensitive" };
  }
  if (!isBlank(courseId)) {
    where.batch = { courseId: toPositiveInt(courseId, "courseId") };
  }
  if (!isBlank(batchId)) {
    const requested = toPositiveInt(batchId, "batchId");
    // Narrow within the student's own batches: an unrelated id yields nothing
    // rather than widening access.
    if (!batchIds.includes(requested)) {
      where.batchId = { in: [] };
    } else {
      where.batchId = requested;
    }
  }
  if (!isBlank(moduleId)) {
    where.moduleId = toPositiveInt(moduleId, "moduleId");
  }
  if (!isBlank(category)) {
    const upper = String(category).toUpperCase();
    if (!ALLOWED_CATEGORIES.includes(upper)) {
      throw httpError(`Invalid category. Allowed values are: ${ALLOWED_CATEGORIES.join(", ")}`);
    }
    where.category = upper;
  }
  if (!isBlank(materialType)) {
    const upper = String(materialType).toUpperCase();
    if (!studentMaterialRepository.STUDENT_MATERIAL_TYPES.includes(upper)) {
      throw httpError(
        `Invalid materialType. Allowed values are: ${studentMaterialRepository.STUDENT_MATERIAL_TYPES.join(", ")}`
      );
    }
    where.materialType = upper;
  }

  // The week rail must show every week of the selected course, including the
  // ones the current week filter excludes, so it is counted before the week is
  // applied to the material query.
  const whereBeforeWeek = { ...where };

  if (!isBlank(weekNumber)) {
    // "none" is how the UI asks for the materials that carry no week.
    if (String(weekNumber).toLowerCase() === "none") {
      where.weekNumber = null;
    } else {
      where.weekNumber = toPositiveInt(weekNumber, "weekNumber");
    }
  }

  const { total, materials } = await studentMaterialRepository.getStudentMaterials({
    where,
    skip: (normalizedPage - 1) * normalizedLimit,
    take: normalizedLimit,
    // Week by week, and within a week oldest first: a student reads a course
    // forwards, not newest-upload first.
    orderBy: [
      { weekNumber: { sort: "asc", nulls: "last" } },
      { uploadedAt: "asc" },
      { materialId: "asc" },
    ],
  });

  const progressMap = await studentMaterialRepository.getProgressMap(
    studentId,
    materials.map((m) => m.materialId)
  );

  const accessEval = await paymentAccessService.evaluateStudentAccess(studentId);

  const formatted = materials.map((material) => {
    const access = paymentAccessService.checkMaterialAccess(material, accessEval);
    return formatMaterial(material, progressMap.get(material.materialId), !access.isAccessible);
  });

  // The student's own courses, so the UI can open on a course picker and offer
  // a course filter without a second request.
  const batches = await studentMaterialRepository.getEnrolledCourses(studentId);

  // Counts for the course picker are deliberately taken across every batch the
  // student can reach, not through the current course filter: the picker has to
  // stay complete while one course is open.
  const allCoursesWhere = studentMaterialRepository.studentVisibleWhere(enrollments, new Date());
  const batchCounts = await studentMaterialRepository.getBatchMaterialCounts(allCoursesWhere);

  const courseMap = new Map();
  batches.forEach((b) => {
    if (!courseMap.has(b.course.courseId)) {
      courseMap.set(b.course.courseId, {
        courseId: b.course.courseId,
        courseName: b.course.courseName,
        durationWeeks: b.course.durationWeeks ?? null,
        coverImageKey: b.course.coverImageKey ?? null,
        materialCount: 0,
        batches: [],
      });
    }
    const entry = courseMap.get(b.course.courseId);
    entry.batches.push({ batchId: b.batchId, batchName: b.batchName });
    entry.materialCount += batchCounts.get(b.batchId) || 0;
  });

  // The weeks that actually hold something, for the course currently in view.
  // Without a course selected this spans them all, which is what the "all
  // courses" view wants.
  const weeks = await studentMaterialRepository.getWeekSummary(whereBeforeWeek);

  return {
    materials: formatted,
    courses: Array.from(courseMap.values()),
    weeks,
    pagination: {
      page: normalizedPage,
      limit: normalizedLimit,
      total,
      totalPages: Math.ceil(total / normalizedLimit) || 0,
    },
  };
}

/**
 * One material, if the student may open it.
 * @param {object} req
 * @returns {Promise<object>}
 */
async function getMaterial(req) {
  const student = await resolveStudentFromReq(req);
  if (!student) {
    throw httpError("A student account is required to view materials", 403);
  }
  const studentId = student.studentId;
  const materialId = toPositiveInt(req.params.materialId, "material ID");

  const enrollments = await studentMaterialRepository.accessibleEnrollments(studentId);
  const visibleWhere = studentMaterialRepository.studentVisibleWhere(enrollments, new Date());

  const material = await studentMaterialRepository.getStudentMaterialById(
    materialId,
    visibleWhere
  );
  if (!material) {
    throw httpError("Material not found", 404);
  }

  const accessEval = await paymentAccessService.evaluateStudentAccess(studentId);
  const access = paymentAccessService.checkMaterialAccess(material, accessEval);

  const progressMap = await studentMaterialRepository.getProgressMap(studentId, [materialId]);

  return formatMaterial(material, progressMap.get(materialId), !access.isAccessible);
}

/**
 * Resolve a material for download, enforcing every rule before handing back a
 * short-lived URL.
 *
 * @param {object} req
 * @returns {Promise<string>} the URL to redirect the browser to
 */
async function getDownloadUrl(req) {
  const student = await resolveStudentFromReq(req);
  if (!student) {
    throw httpError("A student account is required to download materials", 403);
  }
  const studentId = student.studentId;
  const materialId = toPositiveInt(req.params.materialId, "material ID");

  const enrollments = await studentMaterialRepository.accessibleEnrollments(studentId);
  const visibleWhere = studentMaterialRepository.studentVisibleWhere(enrollments, new Date());

  // Enrollment, type, status, visibility and deadline are all enforced here.
  const material = await studentMaterialRepository.getStudentMaterialById(
    materialId,
    visibleWhere
  );
  if (!material) {
    throw httpError("Material not found", 404);
  }

  if (material.allowDownload === false) {
    throw httpError("Downloading this material has been disabled by the administrator", 403);
  }

  const accessEval = await paymentAccessService.evaluateStudentAccess(studentId);
  const access = paymentAccessService.checkMaterialAccess(material, accessEval);
  if (!access.isAccessible) {
    throw httpError(
      "This material is locked because an installment payment is pending. Please settle your installment to unlock.",
      403
    );
  }

  if (!material.fileUrl) {
    throw httpError("Material does not have an associated file", 404);
  }

  if (material.materialType === "LINK") {
    return material.fileUrl;
  }

  const key = storageService.extractKeyFromUrl(material.fileUrl);
  if (!key) {
    // Legacy row that this application does not manage
    return material.fileUrl;
  }

  return await storageService.getSignedDownloadUrl({
    key,
    downloadFileName: material.fileName || undefined,
    inline: material.materialType === "IMAGE",
  });
}

/** File types the LMS can show in its own viewer (no download needed) */
const VIEWABLE_TYPES = ["PDF", "IMAGE"];
const MAX_VIEW_BYTES = 40 * 1024 * 1024;

/**
 * The file of a PDF or image material, for the in-LMS viewer. Used for every viewable material,
 * and the only way to open one whose download is switched off: the bytes go to the signed-in
 * student's viewer (never a download link), with the same enrollment, expiry and payment checks.
 *
 * @returns {Promise<{buffer: Buffer, mimeType: string}>}
 */
async function getViewFile(req) {
  const student = await resolveStudentFromReq(req);
  if (!student) throw httpError("A student account is required to view materials", 403);
  const materialId = toPositiveInt(req.params.materialId, "material ID");

  const enrollments = await studentMaterialRepository.accessibleEnrollments(student.studentId);
  const visibleWhere = studentMaterialRepository.studentVisibleWhere(enrollments, new Date());
  const material = await studentMaterialRepository.getStudentMaterialById(materialId, visibleWhere);
  if (!material) throw httpError("Material not found", 404);
  if (!VIEWABLE_TYPES.includes(material.materialType)) {
    throw httpError("This kind of file cannot be opened in the LMS", 415);
  }

  const accessEval = await paymentAccessService.evaluateStudentAccess(student.studentId);
  const access = paymentAccessService.checkMaterialAccess(material, accessEval);
  if (!access.isAccessible) {
    throw httpError("This material is locked because an installment payment is pending. Please settle your installment to unlock.", 403);
  }

  const key = material.fileUrl ? storageService.extractKeyFromUrl(material.fileUrl) : null;
  if (!key) throw httpError("Material does not have an associated file", 404);
  const buffer = await storageService.readBuffer(key);
  if (buffer.length > MAX_VIEW_BYTES) throw httpError("This file is too large to open in the LMS", 413);
  return {
    buffer,
    mimeType: material.materialType === "PDF" ? "application/pdf" : material.mimeType || "image/png",
  };
}

/**
 * Record that a student opened a material.
 *
 * Deliberately separate from recording progress: this only marks that the
 * material was reached, and is never used for course progress, which counts
 * recordings.
 *
 * @param {object} req
 * @returns {Promise<object>}
 */
async function markOpened(req) {
  const student = await resolveStudentFromReq(req);
  if (!student) {
    throw httpError("A student account is required", 403);
  }
  const studentId = student.studentId;
  const materialId = toPositiveInt(req.params.materialId, "material ID");

  const enrollments = await studentMaterialRepository.accessibleEnrollments(studentId);
  const visibleWhere = studentMaterialRepository.studentVisibleWhere(enrollments, new Date());

  const material = await studentMaterialRepository.getStudentMaterialById(
    materialId,
    visibleWhere
  );
  if (!material) {
    throw httpError("Material not found", 404);
  }

  // A material the student cannot open cannot be marked as read either; the
  // lock would otherwise be recorded as progress the student never made.
  const accessEval = await paymentAccessService.evaluateStudentAccess(studentId);
  const access = paymentAccessService.checkMaterialAccess(material, accessEval);
  if (!access.isAccessible) {
    throw httpError(
      "This material is locked because an installment payment is pending. Please settle your installment to unlock.",
      403
    );
  }

  const lastPage =
    req.body && req.body.lastPage !== undefined && req.body.lastPage !== null
      ? Number(req.body.lastPage)
      : undefined;

  return await studentMaterialRepository.upsertProgress(studentId, materialId, {
    isCompleted: true,
    ...(Number.isInteger(lastPage) && lastPage > 0 ? { lastPage } : {}),
  });
}

module.exports = {
  getViewFile,
  listMaterials,
  getMaterial,
  getDownloadUrl,
  markOpened,
  ALLOWED_CATEGORIES,
};
