const express = require("express");
const router = express.Router();
const { authenticateToken } = require("../middleware/auth.middleware");
const studentMaterialController = require("../controllers/studentMaterial.controller");

/**
 * Student-facing course materials (LMS-MAT-06).
 *
 * Read-only apart from recording that a material was opened. Every route
 * resolves the student from the token and scopes the query to that student's
 * enrollments, so a material belonging to another batch is invisible rather
 * than forbidden.
 *
 * This router must be mounted BEFORE student.route.js, which declares
 * GET /:id and would otherwise capture "/materials" and answer with an
 * invalid-student-ID error.
 */

// More specific paths first, so ":materialId" cannot swallow them.
router.get(
  "/materials/:materialId/download",
  authenticateToken,
  studentMaterialController.downloadMaterial
);

router.get("/materials/:materialId/view", authenticateToken, studentMaterialController.viewMaterial);

router.post(
  "/materials/:materialId/opened",
  authenticateToken,
  studentMaterialController.markOpened
);

router.get("/materials/:materialId", authenticateToken, studentMaterialController.getMaterial);

router.get("/materials", authenticateToken, studentMaterialController.listMaterials);

module.exports = router;
