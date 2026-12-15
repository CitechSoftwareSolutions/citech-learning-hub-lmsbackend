const express = require("express");
const paymentController = require("../controllers/payment.controller");
const manualPaymentService = require("../services/manualPayment.service");
const { authenticate, authorize } = require("../middleware/auth.middleware");

const router = express.Router();

router.use(authenticate, authorize("ADMIN"));

router.get("/", paymentController.getPayments);

// Static paths must come before "/:id" or they would be read as a payment ID
router.get("/methods", paymentController.getPaymentMethods);
router.get("/summary", paymentController.getPaymentSummary);
// Workshop and mock exam takings, from their own booking tables
router.get("/events", paymentController.getEventRevenue);
router.get("/batch-summary", paymentController.getBatchSummary);
router.get("/overdue", paymentController.getOverdueInstallments);

// A payment the student made to the academy directly (cash, a checked bank transfer...)
// GET  /api/payments/enrollments/:enrollmentId/record-options  what can be recorded now
// POST /api/payments/enrollments/:enrollmentId/record          { paymentType?, paymentMethod, reference?, paidAt? }
router.get("/enrollments/:enrollmentId/record-options", async (req, res, next) => {
  try {
    res.json({ status: "success", data: await manualPaymentService.getOptions(req.params.enrollmentId) });
  } catch (error) {
    next(error);
  }
});
router.post("/enrollments/:enrollmentId/record", async (req, res, next) => {
  try {
    const data = await manualPaymentService.record(req.params.enrollmentId, req.body || {});
    res.status(201).json({ status: "success", message: "Payment recorded", data });
  } catch (error) {
    next(error);
  }
});

router.get("/:id", paymentController.getPaymentById);
router.post("/", paymentController.createPayment);
router.post("/enrollments/:enrollmentId/installments", paymentController.setupInstallmentPlan);

// Payment extensions: an admin agrees a later deadline with a student
// PATCH /api/payments/installments/:installmentId/extend   { dueDate | days, note? }
router.patch("/installments/:installmentId/extend", paymentController.extendInstallment);
// POST /api/payments/students/:studentId/extend-overdue    { dueDate | days, note? }
// Reopens the LMS for a student locked by overdue installments
router.post("/students/:studentId/extend-overdue", paymentController.extendStudentOverdue);

module.exports = router;
