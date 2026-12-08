const courseRepository = require("../repositories/course.repository");
const announcementRepository = require("../repositories/announcement.repository");
const env = require("../config/env");

// One public page lists every active free course, so a single link can be
// shared once and keeps working as more free courses are added.
const FREE_COURSES_PATH = "/free-courses";
const MAX_SYNOPSIS_LENGTH = 220;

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

/** Course descriptions carry a hidden <!-- METADATA: {...} --> tag for the admin overview */
function stripCourseMetadata(description) {
  if (!description) return "";
  return description.replace(/<!--\s*METADATA:[\s\S]*?-->/gi, "").trim();
}

/**
 * The origin the public link points at.
 *
 * The admin's browser knows the address the LMS is actually served from (its
 * home, e.g. https://www.citechlearninghub.com/lms), so it passes that as baseUrl; the
 * origin and path are kept, the query and hash dropped. Without one the
 * configured FRONTEND_URL is used.
 *
 * @param {unknown} baseUrl
 * @returns {string}
 */
function resolvePublicOrigin(baseUrl) {
  if (baseUrl === undefined || baseUrl === null || baseUrl === "") {
    return withoutTrailingSlash(new URL(env.FRONTEND_URL));
  }
  let parsed;
  try {
    parsed = new URL(String(baseUrl).trim());
  } catch {
    throw httpError("baseUrl must be a valid http(s) URL");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw httpError("baseUrl must be a valid http(s) URL");
  }
  return withoutTrailingSlash(parsed);
}

/** Origin plus path of a URL, without a trailing slash (the LMS may live under e.g. /lms) */
function withoutTrailingSlash(url) {
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function buildFreeCoursesLink(baseUrl) {
  return `${resolvePublicOrigin(baseUrl)}${FREE_COURSES_PATH}`;
}

/**
 * The plain-text message students receive and anyone can copy and forward.
 * @param {{courseName: string, description?: string|null}} course
 * @param {string} link
 * @returns {string}
 */
function buildShareMessage(course, link) {
  let synopsis = stripCourseMetadata(course.description).replace(/\s+/g, " ");
  if (synopsis.length > MAX_SYNOPSIS_LENGTH) {
    synopsis = `${synopsis.slice(0, MAX_SYNOPSIS_LENGTH - 1).trimEnd()}…`;
  }

  const lines = [`New free course: ${course.courseName}`, ""];
  if (synopsis) lines.push(synopsis, "");
  lines.push(
    "Anyone can join for free, no account or login needed:",
    link,
    "",
    "All of our free courses are listed at this same link. Feel free to share it with anyone who may be interested."
  );
  return lines.join("\n");
}

async function findFreeCourseOrThrow(courseId) {
  const course = await courseRepository.getCourseSharingInfo(courseId);
  if (!course) throw httpError("Course not found", 404);
  if (!course.isFree) throw httpError("Only free courses have a public share link", 409);
  return course;
}

/**
 * The copyable share message and link for a free course (admin view)
 * @param {string|number} courseIdParam
 * @param {unknown} baseUrl
 * @returns {Promise<object>}
 */
async function getFreeCourseShare(courseIdParam, baseUrl) {
  const courseId = parseCourseId(courseIdParam);
  const course = await findFreeCourseOrThrow(courseId);
  const shareLink = buildFreeCoursesLink(baseUrl);

  return {
    courseId: course.courseId,
    courseName: course.courseName,
    // The public page lists ACTIVE free courses only
    isPubliclyListed: course.status === "ACTIVE",
    shareLink,
    shareMessage: buildShareMessage(course, shareLink),
  };
}

/**
 * Send every active student an announcement about a free course, carrying the
 * copyable share message and the public link.
 *
 * @param {string|number} courseIdParam
 * @param {unknown} baseUrl
 * @param {object} requester the authenticated admin
 * @returns {Promise<object>}
 */
async function notifyStudentsAboutFreeCourse(courseIdParam, baseUrl, requester) {
  const createdBy = Number(requester?.userId);
  if (!Number.isInteger(createdBy) || createdBy <= 0) {
    throw httpError("An authenticated administrator is required", 403);
  }

  const courseId = parseCourseId(courseIdParam);
  const course = await findFreeCourseOrThrow(courseId);
  if (course.status !== "ACTIVE") {
    throw httpError(
      "Set the course status to Active before notifying students: only active free courses appear on the public page",
      409
    );
  }

  const shareLink = buildFreeCoursesLink(baseUrl);
  const shareMessage = buildShareMessage(course, shareLink);
  const recipientUserIds = await announcementRepository.findAllStudentUserIds();

  if (recipientUserIds.length === 0) {
    return { notified: false, recipientCount: 0, shareLink, shareMessage };
  }

  const notification = await announcementRepository.createAnnouncementWithRecipients({
    title: `Free course: ${course.courseName}`.slice(0, 200),
    message: shareMessage,
    createdBy,
    targetType: "ALL",
    audiences: [{ audienceType: "ALL" }],
    attachments: [{ kind: "LINK", fileUrl: shareLink, fileName: "Free courses" }],
    recipientUserIds,
  });

  return {
    notified: true,
    notificationId: notification.notificationId,
    recipientCount: recipientUserIds.length,
    shareLink,
    shareMessage,
  };
}

function toPublicCourse(course) {
  const sessions = course.batches
    // Classes are held in the live classroom: no external link is published
    .flatMap((b) => b.courseSessions.map(({ liveUrl: _unused, ...s }) => ({ ...s, batchName: b.batchName })))
    .sort((a, b) => new Date(a.scheduledStartAt) - new Date(b.scheduledStartAt));

  return {
    courseId: course.courseId,
    courseName: course.courseName,
    description: course.description,
    durationWeeks: course.durationWeeks,
    coverImageKey: course.coverImageKey,
    createdAt: course.createdAt,
    modules: course.modules,
    upcomingSessions: sessions,
  };
}

/**
 * Every active free course, for the public page
 * @returns {Promise<Array<object>>}
 */
async function listPublicFreeCourses() {
  const courses = await courseRepository.getPublicFreeCourses();
  return courses.map(toPublicCourse);
}

/**
 * One active free course, for the public page. Paid, inactive and draft courses
 * answer 404 so the public route cannot be used to probe them.
 * @param {string|number} courseIdParam
 * @returns {Promise<object>}
 */
async function getPublicFreeCourse(courseIdParam) {
  const courseId = parseCourseId(courseIdParam);
  const [course] = await courseRepository.getPublicFreeCourses({ courseId });
  if (!course) throw httpError("Free course not found", 404);
  return toPublicCourse(course);
}

module.exports = {
  FREE_COURSES_PATH,
  buildShareMessage,
  resolvePublicOrigin,
  getFreeCourseShare,
  notifyStudentsAboutFreeCourse,
  listPublicFreeCourses,
  getPublicFreeCourse,
};
