const express = require("express");
const router = express.Router();
const {
  listCourses,
  listCourseModules,
  listEnrolledCourses,
  listStudentEnrolledCourses,
} = require("../controllers/courses.controller");

router.get("/courses", listCourses);
router.get("/courses/enrolled", listEnrolledCourses);
router.get("/courses/:course_id/modules", listCourseModules);
router.get("/students/:student_id/courses", listStudentEnrolledCourses);

module.exports = router;
