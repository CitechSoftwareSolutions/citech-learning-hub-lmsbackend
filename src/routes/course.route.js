const express = require("express");
const multer = require("multer");
const courseController = require("../controllers/course.controller");
const freeCourseController = require("../controllers/freeCourse.controller");
const courseOfferController = require("../controllers/courseOffer.controller");
const { MAX_COVER_SIZE_MB } = require("../services/courseCover.service");
const { authenticateToken, requireAdmin } = require("../middleware/auth.middleware");
const env = require("../config/env");

const router = express.Router();

// Multer memory storage for the course cover image (field "cover")
const coverUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_COVER_SIZE_MB * 1024 * 1024, files: 1 },
});

function handleCoverUpload(req, res, next) {
  coverUpload.single("cover")(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({
          success: false,
          message: `Cover image exceeds the maximum allowed size of ${MAX_COVER_SIZE_MB}MB`,
        });
      }
      return res.status(400).json({ success: false, message: `File upload error: ${err.message}` });
    } else if (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next();
  });
}

// Multer memory storage for module file uploads (banner image + curriculum PDF)
const moduleUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: (env.MAX_FILE_SIZE_MB || 50) * 1024 * 1024,
  },
});

function handleModuleUpload(req, res, next) {
  moduleUpload.fields([
    { name: "banner", maxCount: 1 },
    { name: "curriculum", maxCount: 1 },
  ])(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({
          success: false,
          message: `File size exceeds the maximum allowed limit of ${env.MAX_FILE_SIZE_MB || 50}MB`,
        });
      }
      return res.status(400).json({ success: false, message: `File upload error: ${err.message}` });
    } else if (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next();
  });
}

// GET /api/courses - Authenticated users (Admin, Instructor, Student)
router.get("/", authenticateToken, courseController.getCourses);

// POST /api/courses - Authenticated, ADMIN-only (LMS-COURSE-01)
router.post("/", authenticateToken, requireAdmin, courseController.createCourse);

// GET /api/courses/:courseId/modules - List modules for a course
router.get("/:courseId/modules", authenticateToken, courseController.listModules);

// POST /api/courses/:courseId/modules - Create a module (with optional banner + curriculum upload)
router.post("/:courseId/modules", authenticateToken, requireAdmin, handleModuleUpload, courseController.createModule);

// PATCH /api/courses/:courseId/modules/:moduleId - Update a module
router.patch("/:courseId/modules/:moduleId", authenticateToken, requireAdmin, handleModuleUpload, courseController.updateModule);

// DELETE /api/courses/:courseId/modules/:moduleId - Delete a module
router.delete("/:courseId/modules/:moduleId", authenticateToken, requireAdmin, courseController.deleteModule);

// PUT /api/courses/:courseId/cover - Upload or replace the cover image (multipart field "cover")
router.put("/:courseId/cover", authenticateToken, requireAdmin, handleCoverUpload, freeCourseController.uploadCover);

// DELETE /api/courses/:courseId/cover - Remove the cover image
router.delete("/:courseId/cover", authenticateToken, requireAdmin, freeCourseController.removeCover);

// GET /api/courses/:courseId/free-share - Copyable share message and public link of a free course
router.get("/:courseId/free-share", authenticateToken, requireAdmin, freeCourseController.getFreeCourseShare);

// POST /api/courses/:courseId/free-share/notify - Announce a free course to every active student
router.post("/:courseId/free-share/notify", authenticateToken, requireAdmin, freeCourseController.notifyStudents);

// PATCH /api/courses/:courseId/featured - Feature / unfeature the course on the website ({ isFeatured })
router.patch("/:courseId/featured", authenticateToken, requireAdmin, courseOfferController.setFeatured);

// Limited-time offers of a course
router.get("/:courseId/offers", authenticateToken, requireAdmin, courseOfferController.listOffers);
router.post("/:courseId/offers", authenticateToken, requireAdmin, courseOfferController.createOffer);
router.patch("/:courseId/offers/:offerId", authenticateToken, requireAdmin, courseOfferController.updateOffer);
// POST /api/courses/:courseId/offers/:offerId/reuse - Run an earlier offer again with new dates
router.post("/:courseId/offers/:offerId/reuse", authenticateToken, requireAdmin, courseOfferController.reuseOffer);
// POST /api/courses/:courseId/offers/:offerId/end - Stop the offer now (kept as history)
router.post("/:courseId/offers/:offerId/end", authenticateToken, requireAdmin, courseOfferController.endOffer);
// DELETE /api/courses/:courseId/offers/:offerId - Only an offer that has not started
router.delete("/:courseId/offers/:offerId", authenticateToken, requireAdmin, courseOfferController.deleteOffer);

// GET /api/courses/:courseId - Authenticated users
router.get("/:courseId", authenticateToken, courseController.getCourseById);

// PATCH /api/courses/:courseId - Authenticated, ADMIN-only (LMS-COURSE-03)
router.patch("/:courseId", authenticateToken, requireAdmin, courseController.updateCourse);

// DELETE /api/courses/:courseId - Authenticated, ADMIN-only (LMS-COURSE-04)
router.delete("/:courseId", authenticateToken, requireAdmin, courseController.deleteCourse);

module.exports = router;
