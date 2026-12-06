const express = require("express");
const controller = require("../controllers/registrationSlip.controller");
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");

// Admin: bank slips from website course registrations and workshop bookings
const router = express.Router();
router.use(authenticateToken, authorizeRoles("ADMIN"));

router.get("/", controller.list);
router.get("/:slipId/file", controller.file);
router.post("/:slipId/approve", controller.approve);
router.post("/:slipId/reject", controller.reject);

module.exports = router;
