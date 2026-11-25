const publicCourseService = require("../services/publicCourse.service");

// Errors carry a statusCode and are rendered by the global error handler in app.js.

/** GET /api/public/courses (no login) */
async function listPublicCourses(req, res, next) {
  try {
    const data = await publicCourseService.listPublicCourses();
    return res.status(200).json({ success: true, message: "Courses retrieved", count: data.length, data });
  } catch (error) {
    return next(error);
  }
}

/** GET /api/public/courses/:courseId (no login) */
async function getPublicCourse(req, res, next) {
  try {
    const data = await publicCourseService.getPublicCourse(req.params.courseId);
    return res.status(200).json({ success: true, message: "Course retrieved", data });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  listPublicCourses,
  getPublicCourse,
};
