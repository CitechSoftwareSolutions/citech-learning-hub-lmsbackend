const express = require("express");
const multer = require("multer");
const mockExamController = require("../controllers/mockExam.controller");
const { MAX_POSTER_SIZE_MB } = require("../services/mockExam.service");
const { authenticateToken, requireAdmin } = require("../middleware/auth.middleware");

// Admin management of physical mock exams and their seat bookings.
// Mounted at /api/admin/mock-exams.
const router = express.Router();

// Multer memory storage for the poster image (field "poster")
const posterUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_POSTER_SIZE_MB * 1024 * 1024, files: 1 },
});

function handlePosterUpload(req, res, next) {
  posterUpload.single("poster")(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({
          success: false,
          message: `Poster image exceeds the maximum allowed size of ${MAX_POSTER_SIZE_MB}MB`,
        });
      }
      return res.status(400).json({ success: false, message: `File upload error: ${err.message}` });
    } else if (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next();
  });
}

router.use(authenticateToken, requireAdmin);

// GET /api/admin/mock-exams - every mock exam with booked / available slot counts
router.get("/", mockExamController.listExams);

// POST /api/admin/mock-exams - create a mock exam
router.post("/", mockExamController.createExam);

// GET /api/admin/mock-exams/:mockExamId - one exam with booking counts per status
router.get("/:mockExamId", mockExamController.getExam);

// PATCH /api/admin/mock-exams/:mockExamId - edit, publish or close an exam
router.patch("/:mockExamId", mockExamController.updateExam);

// DELETE /api/admin/mock-exams/:mockExamId - delete an exam that has no paid bookings
router.delete("/:mockExamId", mockExamController.deleteExam);

// GET /api/admin/mock-exams/:mockExamId/bookings - the exam's bookings (?status=PAID&search=)
router.get("/:mockExamId/bookings", mockExamController.listBookings);

// POST /api/admin/mock-exams/:mockExamId/bookings/:bookingId/resend-confirmation
router.post("/:mockExamId/bookings/:bookingId/resend-confirmation", mockExamController.resendConfirmation);

// POST /api/admin/mock-exams/:mockExamId/bookings/:bookingId/send-payment-link - email an unpaid booking its "pay now" link
router.post("/:mockExamId/bookings/:bookingId/send-payment-link", mockExamController.sendPaymentLink);

// The online exam: GET/POST .../paper (build it), DELETE .../paper/questions/:id, GET .../results
router.get("/:mockExamId/paper", mockExamController.getPaper);
router.post("/:mockExamId/paper/generate", mockExamController.generatePaper);
router.delete("/:mockExamId/paper/questions/:questionId", mockExamController.removePaperQuestion);
router.get("/:mockExamId/results", mockExamController.listResults);

// POST /api/admin/mock-exams/:mockExamId/send-group-link - email the WhatsApp group link to everyone with a confirmed seat
router.post("/:mockExamId/send-group-link", mockExamController.sendGroupLink);

// POST .../deactivate-pass | reactivate-pass - switch a guest's personal session link off or on (kept either way)
router.post("/:mockExamId/bookings/:bookingId/deactivate-pass", mockExamController.deactivatePass);
router.post("/:mockExamId/bookings/:bookingId/reactivate-pass", mockExamController.reactivatePass);

// PUT /api/admin/mock-exams/:mockExamId/poster - upload or replace the poster (multipart field "poster")
router.put("/:mockExamId/poster", handlePosterUpload, mockExamController.uploadPoster);

// DELETE /api/admin/mock-exams/:mockExamId/poster - remove the poster
router.delete("/:mockExamId/poster", mockExamController.removePoster);

module.exports = router;
