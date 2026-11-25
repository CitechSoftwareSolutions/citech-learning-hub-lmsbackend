const express = require("express");
const feedbackController = require("../controllers/feedback.controller");
const {
  authenticateToken,
  requireStudent,
  requireAdmin,
} = require("../middleware/auth.middleware");

const router = express.Router();

router.use(authenticateToken);

// Student routes
router.post("/", requireStudent, feedbackController.submit);
router.get("/mine", requireStudent, feedbackController.listMine);
router.get("/targets", requireStudent, feedbackController.getTargets);

// Admin routes
router.get("/admin", requireAdmin, feedbackController.listAdmin);
router.get("/admin/stats", requireAdmin, feedbackController.getStats);
router.post("/admin/bulk-status", requireAdmin, feedbackController.bulkStatus);
router.patch("/admin/bulk-status", requireAdmin, feedbackController.bulkStatus);
router.post("/admin/bulk-delete", requireAdmin, feedbackController.bulkDelete);
router.delete("/admin/bulk", requireAdmin, feedbackController.bulkDelete);
router.get("/admin/:id", requireAdmin, feedbackController.getDetail);
router.patch("/admin/:id/review", requireAdmin, feedbackController.review);

module.exports = router;
