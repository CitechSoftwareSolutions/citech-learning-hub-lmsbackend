const express = require("express");
const slipController = require("../controllers/paymentSlip.controller");
const { authenticateToken, authorizeRoles, requireAdmin } = require("../middleware/auth.middleware");

const router = express.Router();

router.use(authenticateToken);

// GET /api/payment-slips - Admin: review queue (filter by status, course, batch, search)
router.get("/", requireAdmin, slipController.list);

// GET /api/payment-slips/:slipId/file - The slip itself: any admin, or the student who uploaded it
router.get("/:slipId/file", authorizeRoles("ADMIN", "STUDENT"), slipController.file);

// POST /api/payment-slips/:slipId/approve - Admin: record the payment as received
router.post("/:slipId/approve", requireAdmin, slipController.approve);

// POST /api/payment-slips/:slipId/reject - Admin: refuse the slip, with a reason for the student
router.post("/:slipId/reject", requireAdmin, slipController.reject);

module.exports = router;
