const express = require("express");
const pay = require("../services/lecturerPay.service");
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");

// Admin: lecturer pay rates, earnings and payouts
const router = express.Router();
router.use(authenticateToken, authorizeRoles("ADMIN"));

const wrap = (fn, status = 200) => async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    res.status(status).json({ success: true, data: await fn(req) });
  } catch (error) {
    next(error);
  }
};

router.get("/summary", wrap((req) => pay.getSummary(req.query)));
router.get("/lecturers/:instructorId", wrap((req) => pay.getStatement(req.params.instructorId, req.query)));
router.post("/lecturers/:instructorId/rates", wrap((req) => pay.addRate(req.params.instructorId, req.body, req.user?.userId), 201));
router.delete("/rates/:rateId", wrap((req) => pay.deleteRate(req.params.rateId)));
router.post("/lecturers/:instructorId/payouts", wrap((req) => pay.addPayout(req.params.instructorId, req.body, req.user?.userId), 201));
router.delete("/payouts/:payoutId", wrap((req) => pay.deletePayout(req.params.payoutId)));
router.patch("/classes/:sessionId/times", wrap((req) => pay.setClassTimes(req.params.sessionId, req.body)));
router.patch("/classes/:sessionId/lecturer", wrap((req) => pay.setClassLecturer(req.params.sessionId, req.body)));

module.exports = router;
