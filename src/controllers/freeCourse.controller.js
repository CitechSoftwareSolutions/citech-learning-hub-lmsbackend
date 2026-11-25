const freeCourseService = require("../services/freeCourse.service");
const courseCoverService = require("../services/courseCover.service");

// Errors carry a statusCode and are rendered by the global error handler in app.js.

/** GET /api/courses/:courseId/free-share (admin) */
async function getFreeCourseShare(req, res, next) {
  try {
    const data = await freeCourseService.getFreeCourseShare(req.params.courseId, req.query.baseUrl);
    return res.status(200).json({ success: true, message: "Share details retrieved", data });
  } catch (error) {
    return next(error);
  }
}

/** POST /api/courses/:courseId/free-share/notify (admin) */
async function notifyStudents(req, res, next) {
  try {
    const data = await freeCourseService.notifyStudentsAboutFreeCourse(
      req.params.courseId,
      req.body?.baseUrl,
      req.user
    );
    const message = data.notified
      ? `Notification sent to ${data.recipientCount} student(s)`
      : "There are no active students to notify yet";
    return res.status(200).json({ success: true, message, data });
  } catch (error) {
    return next(error);
  }
}

/** PUT /api/courses/:courseId/cover (admin, multipart field "cover") */
async function uploadCover(req, res, next) {
  try {
    const data = await courseCoverService.uploadCourseCover(req.params.courseId, req.file);
    return res.status(200).json({ success: true, message: "Cover image updated", data });
  } catch (error) {
    return next(error);
  }
}

/** DELETE /api/courses/:courseId/cover (admin) */
async function removeCover(req, res, next) {
  try {
    const data = await courseCoverService.removeCourseCover(req.params.courseId);
    return res.status(200).json({ success: true, message: "Cover image removed", data });
  } catch (error) {
    return next(error);
  }
}

/** GET /api/public/courses/:courseId/cover (no login) */
async function redirectToCover(req, res, next) {
  try {
    const url = await courseCoverService.getCoverImageUrl(req.params.courseId);
    // Callers version the URL with the cover key, so a short cache is safe and
    // stays inside the signed URL's lifetime.
    res.set("Cache-Control", "public, max-age=120");
    return res.redirect(302, url);
  } catch (error) {
    return next(error);
  }
}

/** GET /api/public/free-courses (no login) */
async function listPublicFreeCourses(req, res, next) {
  try {
    const data = await freeCourseService.listPublicFreeCourses();
    return res.status(200).json({ success: true, message: "Free courses retrieved", count: data.length, data });
  } catch (error) {
    return next(error);
  }
}

/** GET /api/public/free-courses/:courseId (no login) */
async function getPublicFreeCourse(req, res, next) {
  try {
    const data = await freeCourseService.getPublicFreeCourse(req.params.courseId);
    return res.status(200).json({ success: true, message: "Free course retrieved", data });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  getFreeCourseShare,
  notifyStudents,
  uploadCover,
  removeCover,
  redirectToCover,
  listPublicFreeCourses,
  getPublicFreeCourse,
};
