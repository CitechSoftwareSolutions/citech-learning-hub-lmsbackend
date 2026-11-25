const express = require("express");
const multer = require("multer");
const announcementController = require("../controllers/announcement.controller");
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");
const env = require("../config/env");

const router = express.Router();

// Memory storage, matching the Materials module: buffers are streamed straight
// to R2 rather than written to local disk.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: (env.MAX_FILE_SIZE_MB || 50) * 1024 * 1024,
  },
});

/**
 * Accept any number of attachment files on a multipart submission and turn
 * Multer's errors into the same response shape the rest of the API uses.
 */
function handleAttachmentUpload(req, res, next) {
  upload.any()(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({
          success: false,
          message: `File size exceeds the maximum allowed limit of ${env.MAX_FILE_SIZE_MB || 50}MB`,
        });
      }
      return res.status(400).json({
        success: false,
        message: `File upload error: ${err.message}`,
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

// POST /api/announcements/preview-audience - recipient count before sending (ADMIN)
// Declared before /:notificationId so the literal path is not captured as an ID.
router.post(
  "/preview-audience",
  authenticateToken,
  authorizeRoles("ADMIN"),
  announcementController.previewAudience
);

// POST /api/announcements - create and deliver (ADMIN)
router.post(
  "/",
  authenticateToken,
  authorizeRoles("ADMIN"),
  handleAttachmentUpload,
  announcementController.createAnnouncement
);

// GET /api/announcements - paginated list of sent announcements (ADMIN)
router.get(
  "/",
  authenticateToken,
  authorizeRoles("ADMIN"),
  announcementController.listAnnouncements
);

// GET /api/announcements/:notificationId/attachments/:attachmentId
// Authorized download. ADMIN may open any; a STUDENT only one delivered to them.
router.get(
  "/:notificationId/attachments/:attachmentId",
  authenticateToken,
  authorizeRoles("ADMIN", "STUDENT"),
  announcementController.downloadAttachment
);

// GET /api/announcements/:notificationId - detail with read statistics (ADMIN)
router.get(
  "/:notificationId",
  authenticateToken,
  authorizeRoles("ADMIN"),
  announcementController.getAnnouncementById
);

// DELETE /api/announcements/:notificationId - remove an announcement (ADMIN)
router.delete(
  "/:notificationId",
  authenticateToken,
  authorizeRoles("ADMIN"),
  announcementController.deleteAnnouncement
);

module.exports = router;
