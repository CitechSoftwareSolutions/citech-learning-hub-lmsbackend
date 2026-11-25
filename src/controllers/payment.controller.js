const paymentService = require("../services/payment.service");
const eventRevenueService = require("../services/eventRevenue.service");

class PaymentController {
  async createPayment(req, res, next) {
    try {
      const result = await paymentService.createPayment(req.body);
      
      return res.status(201).json({
        status: "success",
        message: "Payment created successfully",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  async getPayments(req, res, next) {
    try {
      const result = await paymentService.getPayments(req.query);
      
      return res.status(200).json({
        status: "success",
        data: result.payments,
        pagination: result.pagination,
      });
    } catch (error) {
      next(error);
    }
  }

  async getPaymentById(req, res, next) {
    try {
      const { id } = req.params;
      const result = await paymentService.getPaymentById(id);
      
      return res.status(200).json({
        status: "success",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  async getPaymentMethods(req, res, next) {
    try {
      const methods = await paymentService.getPaymentMethods();

      return res.status(200).json({
        status: "success",
        data: methods,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/payments/events
   * What workshops and mock exams earned, from their own booking tables.
   */
  async getEventRevenue(req, res, next) {
    try {
      const data = await eventRevenueService.getEventRevenue(req.query);
      return res.status(200).json({ status: "success", data });
    } catch (error) {
      next(error);
    }
  }

  async getPaymentSummary(req, res, next) {
    try {
      const summary = await paymentService.getPaymentSummary(req.query);

      return res.status(200).json({
        status: "success",
        data: summary,
      });
    } catch (error) {
      next(error);
    }
  }

  async getBatchSummary(req, res, next) {
    try {
      const { batches, meta } = await paymentService.getBatchSummary(req.query);

      return res.status(200).json({
        status: "success",
        data: batches,
        meta,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/payments/overdue
   * Every overdue installment (flagged OVERDUE, or UNPAID past its due date),
   * one row per installment, for the admin "who owes what" view.
   */
  async getOverdueInstallments(req, res, next) {
    try {
      const result = await paymentService.getOverdueInstallments(req.query);

      return res.status(200).json({
        status: "success",
        data: result.installments,
        summary: result.summary,
        pagination: result.pagination,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/students/:id/installments/:installmentId/pay
   * A signed-in student starts paying one of their own installments.
   */
  async payInstallment(req, res, next) {
    try {
      const result = await paymentService.initiateInstallmentPayment({
        studentId: req.params.id,
        installmentId: req.params.installmentId,
        requestingUser: req.user,
      });

      return res.status(201).json({
        success: true,
        status: "success",
        message: result.message,
        data: result.data,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/students/:id/enrollments/:enrollmentId/pay
   * A signed-in student pays the remaining fee of a course that has no installment plan.
   */
  async payEnrollment(req, res, next) {
    try {
      const result = await paymentService.initiateEnrollmentPayment({
        studentId: req.params.id,
        enrollmentId: req.params.enrollmentId,
        requestingUser: req.user,
      });

      return res.status(201).json({
        success: true,
        status: "success",
        message: result.message,
        data: result.data,
      });
    } catch (error) {
      next(error);
    }
  }

  async extendInstallment(req, res, next) {
    try {
      const result = await paymentService.extendInstallment(req.params.installmentId, req.body, req.user.userId);
      return res.status(200).json({
        status: "success",
        message: "Payment deadline extended",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  async extendStudentOverdue(req, res, next) {
    try {
      const result = await paymentService.extendStudentOverdue(req.params.studentId, req.body, req.user.userId);
      return res.status(200).json({
        status: "success",
        message: "LMS access reopened with an extended payment deadline",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  async setupInstallmentPlan(req, res, next) {
    try {
      const { enrollmentId } = req.params;
      const { planId, startDate } = req.body;
      const result = await paymentService.setupInstallmentPlan(enrollmentId, planId, startDate);

      return res.status(201).json({
        status: "success",
        message: "Installment plan set up successfully",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new PaymentController();
