const express = require("express");
const multer = require("multer");
const materialController = require("../controllers/material.controller");
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");
const env = require("../config/env");

const router = express.Router();

// Multer memory storage configuration (buffers file in memory for direct R2 streaming)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: (env.MAX_FILE_SIZE_MB || 50) * 1024 * 1024,
  },
});

/**
 * Middleware wrapper to handle Multer file upload errors (such as 413)
 */
function handleUpload(req, res, next) {
  upload.single("file")(req, res, (err) => {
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

function handleUploadArray(req, res, next) {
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

// POST /api/materials/bulk - Authenticated, ADMIN-only (LMS-MAT-02 Bulk)
router.post(
  "/bulk",
  authenticateToken,
  authorizeRoles("ADMIN"),
  handleUploadArray,
  materialController.createMaterialsBulk
);

// POST /api/materials - Authenticated, ADMIN-only (LMS-MAT-02)
router.post(
  "/",
  authenticateToken,
  authorizeRoles("ADMIN"),
  handleUpload,
  materialController.createMaterial
);

// GET /api/materials - Authenticated, ADMIN-only (LMS-MAT-03)
router.get(
  "/",
  authenticateToken,
  authorizeRoles("ADMIN"),
  materialController.getMaterials
);

// GET /api/materials/:materialId/download - Authenticated, ADMIN-only (LMS-MAT-03)
router.get(
  "/:materialId/download",
  authenticateToken,
  authorizeRoles("ADMIN"),
  materialController.downloadMaterial
);

// GET /api/materials/:materialId - Authenticated, ADMIN-only (LMS-MAT-03)
router.get(
  "/:materialId",
  authenticateToken,
  authorizeRoles("ADMIN"),
  materialController.getMaterialById
);

// PATCH /api/materials/:materialId - Authenticated, ADMIN-only (LMS-MAT-04)
router.patch(
  "/:materialId",
  authenticateToken,
  authorizeRoles("ADMIN"),
  handleUpload,
  materialController.updateMaterial
);

// DELETE /api/materials/:materialId - Authenticated, ADMIN-only (LMS-MAT-05)
router.delete(
  "/:materialId",
  authenticateToken,
  authorizeRoles("ADMIN"),
  materialController.deleteMaterial
);

module.exports = router;
