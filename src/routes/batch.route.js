const express = require("express");
const batchController = require("../controllers/batch.controller");
const sessionController = require("../controllers/session.controller");
const examController = require("../controllers/exam.controller");
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");

const router = express.Router();

// POST /api/batches - Authenticated, ADMIN-only (LMS-BATCH-01)
router.post(
  "/",
  authenticateToken,
  authorizeRoles("ADMIN"),
  batchController.createBatch
);

// GET /api/batches - Authenticated, ADMIN-only (LMS-BATCH-02)
router.get(
  "/",
  authenticateToken,
  authorizeRoles("ADMIN"),
  batchController.getBatches
);

// GET /api/batches/suggest-name - The next batch name from the course reference, e.g. PF-JAN-B01
router.get("/suggest-name", authenticateToken, authorizeRoles("ADMIN"), batchController.suggestBatchName);

// GET /api/batches/:batchId - Authenticated, ADMIN-only (LMS-BATCH-02)
router.get(
  "/:batchId",
  authenticateToken,
  authorizeRoles("ADMIN"),
  batchController.getBatchById
);

// GET /api/batches/:batchId/students - the students in a batch (ADMIN)
router.get("/:batchId/students", authenticateToken, authorizeRoles("ADMIN"), batchController.listBatchStudents);

// PATCH /api/batches/:batchId/students/:enrollmentId - change a student's status/access/team or move them (ADMIN)
router.patch("/:batchId/students/:enrollmentId", authenticateToken, authorizeRoles("ADMIN"), batchController.updateBatchStudent);

// DELETE /api/batches/:batchId/students/:enrollmentId - take a student out of a batch (ADMIN)
router.delete("/:batchId/students/:enrollmentId", authenticateToken, authorizeRoles("ADMIN"), batchController.removeBatchStudent);

// POST /api/batches/:batchId/students - Authenticated, ADMIN-only (LMS-BATCH-03)
router.post(
  "/:batchId/students",
  authenticateToken,
  authorizeRoles("ADMIN"),
  batchController.assignStudentToBatch
);

// PATCH /api/batches/:batchId - Edit batch details (ADMIN)
router.patch(
  "/:batchId",
  authenticateToken,
  authorizeRoles("ADMIN"),
  batchController.updateBatch
);

// PATCH /api/batches/:batchId/whatsapp-group - set or clear the batch's WhatsApp group link (ADMIN)
router.patch(
  "/:batchId/whatsapp-group",
  authenticateToken,
  authorizeRoles("ADMIN"),
  batchController.updateBatchGroupLink
);

// POST /api/batches/:batchId/send-group-link - email the group link to the batch's students (ADMIN)
router.post(
  "/:batchId/send-group-link",
  authenticateToken,
  authorizeRoles("ADMIN"),
  batchController.sendBatchGroupLink
);

// DELETE /api/batches/:batchId - Authenticated, ADMIN-only (LMS-BATCH-04)
router.delete(
  "/:batchId",
  authenticateToken,
  authorizeRoles("ADMIN"),
  batchController.deleteBatch
);

// POST /api/batches/:batchId/sessions/generate - Generate recurring sessions
router.post(
  "/:batchId/sessions/generate",
  authenticateToken,
  authorizeRoles("ADMIN"),
  sessionController.generateBatchSchedule
);

// POST /api/batches/:batchId/sessions - Add one extra session (ADMIN, or a lecturer of the batch)
router.post(
  "/:batchId/sessions",
  authenticateToken,
  authorizeRoles("ADMIN", "INSTRUCTOR"),
  sessionController.addExtraSession
);

// PUT /api/batches/:batchId/zoom-link - Set the Zoom link of the batch's classes (ADMIN)
router.put(
  "/:batchId/zoom-link",
  authenticateToken,
  authorizeRoles("ADMIN"),
  sessionController.setBatchZoomLink
);

// GET /api/batches/:batchId/sessions - Get batch sessions
router.get(
  "/:batchId/sessions",
  authenticateToken,
  authorizeRoles("ADMIN"),
  sessionController.getBatchSessions
);

// POST /api/batches/:batchId/exams - Schedule mock/final exam
router.post(
  "/:batchId/exams",
  authenticateToken,
  authorizeRoles("ADMIN"),
  examController.createBatchExam
);

// GET /api/batches/:batchId/exams - Get batch exams
router.get(
  "/:batchId/exams",
  authenticateToken,
  authorizeRoles("ADMIN"),
  examController.getBatchExams
);

module.exports = router;
