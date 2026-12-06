const express = require("express");
const dues = require("../services/dues.service");
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");

// Admin: students' unpaid installments and reminder emails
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

router.get("/", wrap((req) => dues.listDues(req.query)));
router.post("/remind", wrap((req) => dues.sendReminders(req.body)));

module.exports = router;
