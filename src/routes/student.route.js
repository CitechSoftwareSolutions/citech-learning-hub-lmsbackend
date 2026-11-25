const express = require("express");
const multer = require("multer");
const studentController = require("../controllers/student.controller");
const studentSettingsController = require("../controllers/student-settings.controller");
const paymentController = require("../controllers/payment.controller");
const slipController = require("../controllers/paymentSlip.controller");
const { handleSlipUpload } = require("../middleware/uploadSlip");
const {
  authenticateToken,
  requireAdmin,
  requireAdminOrInstructor,
  requireStudent,
  requireSelfOrAdmin,
} = require("../middleware/auth.middleware");
const {
  validateBatchAssignment,
  validateBulkBatchAssignment,
  validateUpdateEnrollment,
  validateBatchTransfer,
  validateFormalUnenrollment,
} = require("../validators/student.validator");

const router = express.Router();

// Memory storage for student avatar uploads
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15MB
  },
});

function handleImageUpload(req, res, next) {
  upload.single("image")(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({
          success: false,
          message: "Image file size exceeds the maximum allowed limit of 15MB",
        });
      }
      return res.status(400).json({
        success: false,
        message: `Upload error: ${err.message}`,
      });
    } else if (err) {
      return res.status(400).json({
        success: false,
        message: err.message,
      });
    }
    next();
  });
}

// ==========================================
// STUDENT SETTINGS & PREFERENCES (STUDENT ONLY)
// ==========================================
router.get("/settings/profile", authenticateToken, studentSettingsController.getProfile);
router.patch("/settings/profile", authenticateToken, studentSettingsController.updateProfile);
router.post("/settings/profile/photo", authenticateToken, handleImageUpload, studentSettingsController.uploadProfilePhoto);
router.delete("/settings/profile/photo", authenticateToken, studentSettingsController.removeProfilePhoto);

router.patch("/settings/security/password", authenticateToken, studentSettingsController.changePassword);
router.patch("/settings/security/email", authenticateToken, studentSettingsController.changeEmail);
router.get("/settings/security/sessions", authenticateToken, studentSettingsController.getSessionInfo);

router.get("/settings/preferences", authenticateToken, studentSettingsController.getPreferences);
router.patch("/settings/preferences", authenticateToken, studentSettingsController.savePreferences);
router.get("/settings/export-data", authenticateToken, studentSettingsController.exportData);

// POST /api/students/register - Public/Admin student registration
router.post("/register", studentController.registerStudent);

// POST /api/students - Admin student creation
router.post("/", authenticateToken, requireAdmin, studentController.registerStudent);

// POST /api/students/batches/bulk-assign - Bulk assign multiple students to a batch (ADMIN only)
router.post(
  "/batches/bulk-assign",
  authenticateToken,
  requireAdmin,
  validateBulkBatchAssignment,
  studentController.bulkAssignStudentsToBatch
);

// GET /api/students/next-code - Get next sequential student registration ID (ADMIN only)
router.get(
  "/next-code",
  authenticateToken,
  requireAdmin,
  studentController.getNextStudentCode
);

// GET /api/students - List, search, and filter students (ADMIN and INSTRUCTOR)
router.get(
  "/",
  authenticateToken,
  requireAdminOrInstructor,
  studentController.getStudents
);

// GET /api/students/dashboard - Get authenticated student's dashboard data (STUDENT or ADMIN)
router.get(
  "/dashboard",
  authenticateToken,
  studentController.getStudentDashboard
);

// GET /api/students/payment-access-status - Check student payment compliance & overdue status
router.get(
  "/payment-access-status",
  authenticateToken,
  studentController.getPaymentAccessStatus
);

// PATCH /api/students/notifications/:id/read - Mark single notification as read
router.patch(
  "/notifications/:id/read",
  authenticateToken,
  studentController.markNotificationRead
);

// POST /api/students/notifications/mark-all-read - Mark all notifications as read
router.post(
  "/notifications/mark-all-read",
  authenticateToken,
  studentController.markAllNotificationsRead
);

// POST /api/students/bulk-delete - Bulk delete students (ADMIN only)
router.post(
  "/bulk-delete",
  authenticateToken,
  requireAdmin,
  studentController.bulkDeleteStudents
);

// DELETE /api/students/bulk - Bulk delete students (ADMIN only)
router.delete(
  "/bulk",
  authenticateToken,
  requireAdmin,
  studentController.bulkDeleteStudents
);

// PATCH /api/students/bulk-status - Bulk update student status (ADMIN only)
router.patch(
  "/bulk-status",
  authenticateToken,
  requireAdmin,
  studentController.bulkUpdateStudentStatus
);

// POST /api/students/bulk-status - Bulk update student status (ADMIN only)
router.post(
  "/bulk-status",
  authenticateToken,
  requireAdmin,
  studentController.bulkUpdateStudentStatus
);

// GET /api/students/:id - Get student details by ID (ADMIN, INSTRUCTOR, or Self)
router.get(
  "/:id",
  authenticateToken,
  studentController.getStudentById
);

// PUT /api/students/:id - Update student profile (ADMIN or Self)
router.put(
  "/:id",
  authenticateToken,
  requireSelfOrAdmin("id"),
  studentController.updateStudent
);

// PATCH /api/students/:id - Partially update student profile (ADMIN or Self)
router.patch(
  "/:id",
  authenticateToken,
  requireSelfOrAdmin("id"),
  studentController.updateStudent
);

// DELETE /api/students/:id - Delete student account (ADMIN only)
router.delete(
  "/:id",
  authenticateToken,
  requireAdmin,
  studentController.deleteStudent
);

// POST /api/students/:id/installments/:installmentId/pay - A student pays one of their own installments
router.post(
  "/:id/installments/:installmentId/pay",
  authenticateToken,
  requireStudent,
  requireSelfOrAdmin("id"),
  paymentController.payInstallment
);

// POST /api/students/:id/enrollments/:enrollmentId/pay - A student pays the remaining fee of a course with no installment plan
router.post(
  "/:id/enrollments/:enrollmentId/pay",
  authenticateToken,
  requireStudent,
  requireSelfOrAdmin("id"),
  paymentController.payEnrollment
);

// POST /api/students/:id/payment-slips - A student uploads a bank slip for an installment or their course fee
router.post(
  "/:id/payment-slips",
  authenticateToken,
  requireStudent,
  requireSelfOrAdmin("id"),
  handleSlipUpload,
  slipController.submit
);

// GET /api/students/:id/payment-slips - A student's own uploaded slips and their review status
router.get(
  "/:id/payment-slips",
  authenticateToken,
  requireStudent,
  requireSelfOrAdmin("id"),
  slipController.listMine
);

// POST /api/students/:id/batches/transfer - Transfer student to a different batch (ADMIN only)
router.post(
  "/:id/batches/transfer",
  authenticateToken,
  requireAdmin,
  validateBatchTransfer,
  studentController.transferStudentBatch
);

// POST /api/students/:id/batches - Assign student to a batch (ADMIN only)
router.post(
  "/:id/batches",
  authenticateToken,
  requireAdmin,
  validateBatchAssignment,
  studentController.assignStudentToBatch
);

// GET /api/students/:id/batches - Get all batch enrollments for a student (ADMIN, INSTRUCTOR, or Self)
router.get(
  "/:id/batches",
  authenticateToken,
  studentController.getStudentBatches
);

// GET /api/students/:id/courses - Get enrolled courses for a student
router.get(
  "/:id/courses",
  studentController.getStudentEnrolledCourses
);

// PATCH /api/students/:id/batches/:batchId - Give/block LMS access or update status (ADMIN only)
router.patch(
  "/:id/batches/:batchId",
  authenticateToken,
  requireAdmin,
  validateUpdateEnrollment,
  studentController.updateStudentBatchEnrollment
);

// POST /api/students/:id/batches/:batchId/unenroll - Formal unenrollment with reason (ADMIN only)
router.post(
  "/:id/batches/:batchId/unenroll",
  authenticateToken,
  requireAdmin,
  validateFormalUnenrollment,
  studentController.unenrollStudentFromBatch
);

// DELETE /api/students/:id/batches/:batchId - Unenroll/remove student from a batch (ADMIN only)
router.delete(
  "/:id/batches/:batchId",
  authenticateToken,
  requireAdmin,
  studentController.removeStudentFromBatch
);

module.exports = router;



