const express = require("express");
const unpaidRegistrations = require("../services/unpaidRegistration.service");
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");

// Admin: people who registered but have not sent a bank slip, and reminder emails to them
const router = express.Router();
router.use(authenticateToken, authorizeRoles("ADMIN"));

const wrap = (fn) => async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data: await fn(req) });
  } catch (error) {
    next(error);
  }
};

router.get("/", wrap((req) => unpaidRegistrations.listUnpaid(req.query)));
router.post("/:type/:id/reminder", wrap((req) => unpaidRegistrations.sendReminder(req.params.type, req.params.id)));

module.exports = router;
