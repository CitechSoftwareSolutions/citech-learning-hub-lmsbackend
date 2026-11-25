const feedbackService = require("../services/feedback.service");

class FeedbackController {
  /**
   * POST /api/feedback
   * Student submits feedback
   */
  async submit(req, res, next) {
    try {
      const feedback = await feedbackService.submitFeedback(req.user, req.body);
      return res.status(201).json({
        success: true,
        message: "Thank you! Your feedback has been submitted successfully.",
        data: feedback,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/feedback/mine
   * Student views their feedback history
   */
  async listMine(req, res, next) {
    try {
      const result = await feedbackService.getStudentFeedbacks(req.user, req.query);
      return res.status(200).json({
        success: true,
        data: result.items,
        pagination: {
          total: result.total,
          page: result.page,
          limit: result.limit,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/feedback/targets
   * Returns enrolled courses, lectures, and quizzes for feedback selector
   */
  async getTargets(req, res, next) {
    try {
      const targets = await feedbackService.getFeedbackTargets(req.user);
      return res.status(200).json({
        success: true,
        data: targets,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/feedback/admin
   * Admin lists all feedbacks with filters & pagination
   */
  async listAdmin(req, res, next) {
    try {
      const result = await feedbackService.listAdminFeedback(req.query);
      return res.status(200).json({
        success: true,
        data: result.items,
        pagination: {
          total: result.total,
          page: result.page,
          limit: result.limit,
          totalPages: result.totalPages,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/feedback/admin/stats
   * Admin fetches KPI summary statistics
   */
  async getStats(req, res, next) {
    try {
      const stats = await feedbackService.getAdminFeedbackStats();
      return res.status(200).json({
        success: true,
        data: stats,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/feedback/admin/:id
   * Admin fetches single feedback record
   */
  async getDetail(req, res, next) {
    try {
      const { id } = req.params;
      const feedback = await feedbackService.getFeedbackById(id);
      return res.status(200).json({
        success: true,
        data: feedback,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/feedback/admin/:id/review
   * Admin updates status and adds an optional response
   */
  async review(req, res, next) {
    try {
      const { id } = req.params;
      const updated = await feedbackService.reviewFeedback(id, req.user, req.body);
      return res.status(200).json({
        success: true,
        message: "Feedback review status updated successfully.",
        data: updated,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/feedback/admin/bulk-status
   * PATCH /api/feedback/admin/bulk-status
   * Admin bulk updates status for multiple feedback records
   */
  async bulkStatus(req, res, next) {
    try {
      const { feedbackIds, status } = req.body;
      const result = await feedbackService.bulkUpdateFeedbackStatus(feedbackIds, status, req.user);
      return res.status(200).json({
        success: true,
        message: `Successfully updated status to ${status} for ${result.count} feedback record(s)`,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/feedback/admin/bulk-delete
   * DELETE /api/feedback/admin/bulk
   * Admin bulk deletes multiple feedback records
   */
  async bulkDelete(req, res, next) {
    try {
      const { feedbackIds } = req.body;
      const result = await feedbackService.bulkDeleteFeedback(feedbackIds, req.user);
      return res.status(200).json({
        success: true,
        message: `Successfully deleted ${result.count} feedback record(s)`,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new FeedbackController();
