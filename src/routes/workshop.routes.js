const express = require("express");
const multer = require("multer");
const workshopController = require("../controllers/workshop.controller");
const { MAX_POSTER_SIZE_MB } = require("../services/workshop.service");
const { authenticateToken, requireAdmin } = require("../middleware/auth.middleware");

// Admin management of workshops and their seat bookings.
// Mounted at /api/admin/workshops.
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

// GET /api/admin/workshops - every workshop with booked / available slot counts
router.get("/", workshopController.listWorkshops);

// POST /api/admin/workshops - create a workshop
router.post("/", workshopController.createWorkshop);

// GET /api/admin/workshops/:workshopId - one workshop with booking counts per status
router.get("/:workshopId", workshopController.getWorkshop);

// PATCH /api/admin/workshops/:workshopId - edit, publish or close an workshop
router.patch("/:workshopId", workshopController.updateWorkshop);

// DELETE /api/admin/workshops/:workshopId - delete an workshop that has no paid bookings
router.delete("/:workshopId", workshopController.deleteWorkshop);

// GET /api/admin/workshops/:workshopId/bookings - the workshop's bookings (?status=PAID&search=)
router.get("/:workshopId/bookings", workshopController.listBookings);

// POST /api/admin/workshops/:workshopId/bookings/:bookingId/resend-confirmation
router.post("/:workshopId/bookings/:bookingId/resend-confirmation", workshopController.resendConfirmation);

// POST /api/admin/workshops/:workshopId/bookings/:bookingId/send-payment-link - email an unpaid booking its "pay now" link
router.post("/:workshopId/bookings/:bookingId/send-payment-link", workshopController.sendPaymentLink);

// POST /:workshopId/send-group-link - email the WhatsApp group link to everyone with a confirmed seat
router.post("/:workshopId/send-group-link", workshopController.sendGroupLink);

// POST .../deactivate-pass | reactivate-pass - switch a guest's personal session link off or on (kept either way)
router.post("/:workshopId/bookings/:bookingId/deactivate-pass", workshopController.deactivatePass);
router.post("/:workshopId/bookings/:bookingId/reactivate-pass", workshopController.reactivatePass);

// PUT /api/admin/workshops/:workshopId/poster - upload or replace the poster (multipart field "poster")
router.put("/:workshopId/poster", handlePosterUpload, workshopController.uploadPoster);

// DELETE /api/admin/workshops/:workshopId/poster - remove the poster
router.delete("/:workshopId/poster", workshopController.removePoster);

module.exports = router;
