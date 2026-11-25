const feedbackRepo = require("../repositories/feedback.repository");
const prisma = require("../config/db");

class FeedbackService {
  /**
   * Submit new feedback from student
   */
  async submitFeedback(user, payload) {
    // 1. Resolve student record from user
    const student = await prisma.student.findUnique({
      where: { userId: user.userId },
    });

    if (!student) {
      const err = new Error("Student profile not found for this user account.");
      err.statusCode = 404;
      throw err;
    }

    const {
      feedbackType,
      courseId,
      batchId,
      recordingId,
      examId,
      rating,
      category,
      subject,
      comment,
      isAnonymous,
    } = payload;

    // 2. Validate input
    const validTypes = ["COURSE", "LECTURE", "QUIZ", "GENERAL"];
    if (!feedbackType || !validTypes.includes(feedbackType)) {
      const err = new Error(`Invalid feedback type. Must be one of: ${validTypes.join(", ")}`);
      err.statusCode = 400;
      throw err;
    }

    const numRating = Number(rating);
    if (!numRating || isNaN(numRating) || numRating < 1 || numRating > 5) {
      const err = new Error("Rating must be an integer between 1 and 5.");
      err.statusCode = 400;
      throw err;
    }

    if (!comment || typeof comment !== "string" || !comment.trim()) {
      const err = new Error("Feedback comment cannot be empty.");
      err.statusCode = 400;
      throw err;
    }

    const feedbackData = {
      studentId: student.studentId,
      feedbackType,
      courseId: courseId ? Number(courseId) : null,
      batchId: batchId ? Number(batchId) : null,
      recordingId: recordingId ? Number(recordingId) : null,
      examId: examId ? Number(examId) : null,
      rating: Math.round(numRating),
      category: category ? String(category).trim() : null,
      subject: subject ? String(subject).trim() : null,
      comment: comment.trim(),
      isAnonymous: Boolean(isAnonymous),
      status: "PENDING",
    };

    return feedbackRepo.createFeedback(feedbackData);
  }

  /**
   * List authenticated student's feedback history
   */
  async getStudentFeedbacks(user, query = {}) {
    const student = await prisma.student.findUnique({
      where: { userId: user.userId },
    });

    if (!student) {
      const err = new Error("Student profile not found.");
      err.statusCode = 404;
      throw err;
    }

    return feedbackRepo.findStudentFeedbacks(student.studentId, query);
  }

  /**
   * Get available courses, lectures, quizzes for the student's submission modal
   */
  async getFeedbackTargets(user) {
    const student = await prisma.student.findUnique({
      where: { userId: user.userId },
    });

    if (!student) {
      return { courses: [], lectures: [], quizzes: [] };
    }

    return feedbackRepo.findStudentAvailableTargets(student.studentId);
  }

  /**
   * List feedback for admin with filter, search, pagination
   */
  async listAdminFeedback(query) {
    return feedbackRepo.findAllFeedback(query);
  }

  /**
   * Get admin feedback stats
   */
  async getAdminFeedbackStats() {
    return feedbackRepo.getFeedbackStats();
  }

  /**
   * Admin reviews and responds to feedback
   */
  async reviewFeedback(feedbackId, adminUser, payload) {
    const existing = await feedbackRepo.findFeedbackById(feedbackId);
    if (!existing) {
      const err = new Error("Feedback record not found.");
      err.statusCode = 404;
      throw err;
    }

    const { status, adminResponse } = payload;
    const validStatuses = ["PENDING", "REVIEWED", "RESOLVED", "ARCHIVED"];

    if (status && !validStatuses.includes(status)) {
      const err = new Error(`Invalid status. Must be one of: ${validStatuses.join(", ")}`);
      err.statusCode = 400;
      throw err;
    }

    return feedbackRepo.updateFeedbackReview(feedbackId, {
      status: status || existing.status,
      adminResponse: adminResponse !== undefined ? adminResponse : existing.adminResponse,
      reviewedBy: adminUser.userId,
      reviewedAt: new Date(),
    });
  }

  /**
   * Get single feedback by ID for admin review
   */
  async getFeedbackById(feedbackId) {
    const feedback = await feedbackRepo.findFeedbackById(feedbackId);
    if (!feedback) {
      const err = new Error("Feedback record not found.");
      err.statusCode = 404;
      throw err;
    }
    return feedback;
  }

  /**
   * Bulk update status for multiple feedbacks
   */
  async bulkUpdateFeedbackStatus(feedbackIds, status, adminUser) {
    if (!Array.isArray(feedbackIds) || feedbackIds.length === 0) {
      const err = new Error("feedbackIds must be a non-empty array of IDs.");
      err.statusCode = 400;
      throw err;
    }

    const validStatuses = ["PENDING", "REVIEWED", "RESOLVED", "ARCHIVED"];
    if (!status || !validStatuses.includes(status)) {
      const err = new Error(`Invalid status. Must be one of: ${validStatuses.join(", ")}`);
      err.statusCode = 400;
      throw err;
    }

    const sanitizedIds = Array.from(
      new Set(
        feedbackIds
          .map((id) => Number(id))
          .filter((id) => Number.isInteger(id) && id > 0)
      )
    );

    if (sanitizedIds.length === 0) {
      const err = new Error("No valid feedback IDs provided.");
      err.statusCode = 400;
      throw err;
    }

    return feedbackRepo.bulkUpdateFeedbackStatus(sanitizedIds, status, adminUser?.userId);
  }

  /**
   * Bulk delete multiple feedbacks
   */
  async bulkDeleteFeedback(feedbackIds, adminUser) {
    if (!Array.isArray(feedbackIds) || feedbackIds.length === 0) {
      const err = new Error("feedbackIds must be a non-empty array of IDs.");
      err.statusCode = 400;
      throw err;
    }

    const sanitizedIds = Array.from(
      new Set(
        feedbackIds
          .map((id) => Number(id))
          .filter((id) => Number.isInteger(id) && id > 0)
      )
    );

    if (sanitizedIds.length === 0) {
      const err = new Error("No valid feedback IDs provided.");
      err.statusCode = 400;
      throw err;
    }

    return feedbackRepo.bulkDeleteFeedback(sanitizedIds);
  }
}

module.exports = new FeedbackService();
