const express = require("express");
const multer = require("multer");
const adminController = require("../controllers/admin.controller");
const settingsController = require("../controllers/settings.controller");
const { authenticateToken, requireAdmin } = require("../middleware/auth.middleware");
const {
  validateProfileUpdate,
  validatePasswordChange,
  validateEmailChange,
} = require("../validators/settings.validator");

const router = express.Router();

// Memory storage for profile photo and logo uploads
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
// ADMIN DASHBOARD
// ==========================================
router.get("/dashboard", authenticateToken, requireAdmin, adminController.getAdminDashboard);

// ==========================================
// ADMIN SETTINGS: PROFILE
// ==========================================
router.get("/settings/profile", authenticateToken, requireAdmin, settingsController.getProfile);
router.patch(
  "/settings/profile",
  authenticateToken,
  requireAdmin,
  validateProfileUpdate,
  settingsController.updateProfile
);
router.post(
  "/settings/profile/photo",
  authenticateToken,
  requireAdmin,
  handleImageUpload,
  settingsController.uploadProfilePhoto
);
router.delete("/settings/profile/photo", authenticateToken, requireAdmin, settingsController.removeProfilePhoto);

// ==========================================
// ADMIN SETTINGS: SECURITY
// ==========================================
router.patch(
  "/settings/security/password",
  authenticateToken,
  requireAdmin,
  validatePasswordChange,
  settingsController.changePassword
);
router.patch(
  "/settings/security/email",
  authenticateToken,
  requireAdmin,
  validateEmailChange,
  settingsController.changeEmail
);
router.get("/settings/security/sessions", authenticateToken, requireAdmin, settingsController.getSessionInfo);

// ==========================================
// ADMIN SETTINGS: PREFERENCES (Appearance & Notifications)
// ==========================================
router.get("/settings/preferences", authenticateToken, requireAdmin, settingsController.getUserPreferences);
router.patch("/settings/preferences", authenticateToken, requireAdmin, settingsController.saveUserPreferences);

// ==========================================
// ADMIN SETTINGS: SYSTEM, BRANDING & PAYMENT CONFIGURATION
// ==========================================
router.get("/settings/system", authenticateToken, requireAdmin, settingsController.getSystemSettings);
router.patch("/settings/system", authenticateToken, requireAdmin, settingsController.saveSystemSettings);
router.post(
  "/settings/system/logo",
  authenticateToken,
  requireAdmin,
  handleImageUpload,
  settingsController.uploadLmsLogo
);

module.exports = router;
