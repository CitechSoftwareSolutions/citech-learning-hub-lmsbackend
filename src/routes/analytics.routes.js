const express = require("express");
const router = express.Router();
const {
  getStudentModuleStrength,
  getStudentFinalMockTrend,
  getCohortModuleStrength,
} = require("../controllers/analytics.controller");

// Student analytics
router.get("/students/:student_id/analytics/module-strength", getStudentModuleStrength);
router.get("/students/:student_id/analytics/final-mock-trend", getStudentFinalMockTrend);

// Admin cohort analytics
router.get("/admin/courses/:course_id/analytics/cohort-module-strength", getCohortModuleStrength);

module.exports = router;
