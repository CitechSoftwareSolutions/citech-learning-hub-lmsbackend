const courseRepository = require("../repositories/course.repository");
const storageService = require("./storage.service");
const { detectSlipFileType } = require("../utils/fileSignature");

const COVER_FOLDER = "course-covers";
const ALLOWED_COVER_MIMES = ["image/jpeg", "image/png", "image/webp"];
const MAX_COVER_SIZE_MB = 5;

function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function parseCourseId(courseIdParam) {
  const courseId = Number(courseIdParam);
  if (!Number.isInteger(courseId) || courseId <= 0) {
    throw httpError("Invalid course ID. Must be a positive integer");
  }
  return courseId;
}

async function findCourseOrThrow(courseId) {
  const course = await courseRepository.getCourseSharingInfo(courseId);
  if (!course) throw httpError("Course not found", 404);
  return course;
}

/**
 * Upload or replace a course's cover image.
 *
 * The file is judged by its leading bytes, not the browser's Content-Type. The
 * new object is stored and recorded before the old one is removed, so a failed
 * upload or database write never leaves the course without its previous cover.
 *
 * @param {string|number} courseIdParam
 * @param {Express.Multer.File} file
 * @returns {Promise<{courseId: number, coverImageKey: string}>}
 */
async function uploadCourseCover(courseIdParam, file) {
  const courseId = parseCourseId(courseIdParam);
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw httpError("A cover image file is required (form field 'cover')");
  }

  const detected = detectSlipFileType(file.buffer);
  if (!detected || !ALLOWED_COVER_MIMES.includes(detected.mime)) {
    throw httpError("Cover image must be a JPEG, PNG or WebP image");
  }

  const course = await findCourseOrThrow(courseId);

  const { key } = await storageService.uploadFile({
    buffer: file.buffer,
    originalname: `cover.${detected.ext}`,
    mimetype: detected.mime,
    folder: COVER_FOLDER,
  });

  let updated;
  try {
    updated = await courseRepository.setCourseCoverKey(courseId, key);
  } catch (err) {
    await storageService.deleteFile(key);
    throw err;
  }

  if (course.coverImageKey && course.coverImageKey !== key) {
    storageService.deleteFile(course.coverImageKey);
  }

  return updated;
}

/**
 * Remove a course's cover image
 * @param {string|number} courseIdParam
 * @returns {Promise<{courseId: number, coverImageKey: null}>}
 */
async function removeCourseCover(courseIdParam) {
  const courseId = parseCourseId(courseIdParam);
  const course = await findCourseOrThrow(courseId);

  const updated = await courseRepository.setCourseCoverKey(courseId, null);
  if (course.coverImageKey) {
    storageService.deleteFile(course.coverImageKey);
  }
  return updated;
}

/**
 * A short-lived signed URL for a course's cover image.
 *
 * Covers are promotional images shown on the public free-courses page as well as
 * to admins and students, so this is reachable without signing in. The bucket is
 * private, so the browser is redirected to a signed URL instead of a stored one.
 *
 * @param {string|number} courseIdParam
 * @returns {Promise<string>}
 */
async function getCoverImageUrl(courseIdParam) {
  const courseId = parseCourseId(courseIdParam);
  const course = await courseRepository.getCourseSharingInfo(courseId);
  if (!course || !course.coverImageKey) {
    throw httpError("Cover image not found", 404);
  }
  return await storageService.getSignedDownloadUrl({ key: course.coverImageKey, inline: true });
}

module.exports = {
  uploadCourseCover,
  removeCourseCover,
  getCoverImageUrl,
  MAX_COVER_SIZE_MB,
};
