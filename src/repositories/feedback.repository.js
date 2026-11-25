const prisma = require("../config/db");

class FeedbackRepository {
  /**
   * Create a new student feedback
   */
  async createFeedback(data) {
    return prisma.studentFeedback.create({
      data,
      include: {
        course: { select: { courseId: true, courseName: true } },
        batch: { select: { batchId: true, batchName: true } },
      },
    });
  }

  /**
   * List feedback submitted by a specific student
   */
  async findStudentFeedbacks(studentId, { page = 1, limit = 50 } = {}) {
    const skip = (Number(page) - 1) * Number(limit);
    const take = Number(limit);

    const [items, total] = await Promise.all([
      prisma.studentFeedback.findMany({
        where: { studentId: Number(studentId) },
        orderBy: { createdAt: "desc" },
        skip,
        take,
        include: {
          course: { select: { courseId: true, courseName: true } },
          batch: { select: { batchId: true, batchName: true } },
          reviewer: { select: { fullName: true } },
        },
      }),
      prisma.studentFeedback.count({
        where: { studentId: Number(studentId) },
      }),
    ]);

    return { items, total, page: Number(page), limit: Number(limit) };
  }

  /**
   * Find single feedback by ID
   */
  async findFeedbackById(feedbackId) {
    return prisma.studentFeedback.findUnique({
      where: { feedbackId: Number(feedbackId) },
      include: {
        student: {
          include: {
            user: { select: { userId: true, fullName: true, email: true, profileImage: true } },
          },
        },
        course: { select: { courseId: true, courseName: true } },
        batch: { select: { batchId: true, batchName: true } },
        reviewer: { select: { userId: true, fullName: true, email: true } },
      },
    });
  }

  /**
   * List feedback for admin with filters, search, and pagination
   */
  async findAllFeedback({
    status,
    feedbackType,
    rating,
    search,
    page = 1,
    limit = 20,
  } = {}) {
    const skip = (Number(page) - 1) * Number(limit);
    const take = Number(limit);

    const where = {};

    if (status && status !== "ALL") {
      where.status = status;
    }

    if (feedbackType && feedbackType !== "ALL") {
      where.feedbackType = feedbackType;
    }

    if (rating) {
      const numRating = Number(rating);
      if (!isNaN(numRating) && numRating >= 1 && numRating <= 5) {
        where.rating = numRating;
      }
    }

    if (search && search.trim()) {
      const term = search.trim();
      where.OR = [
        { subject: { contains: term, mode: "insensitive" } },
        { comment: { contains: term, mode: "insensitive" } },
        { category: { contains: term, mode: "insensitive" } },
        { course: { courseName: { contains: term, mode: "insensitive" } } },
        { student: { studentCode: { contains: term, mode: "insensitive" } } },
        { student: { user: { fullName: { contains: term, mode: "insensitive" } } } },
      ];
    }

    const [items, total] = await Promise.all([
      prisma.studentFeedback.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take,
        include: {
          student: {
            include: {
              user: { select: { userId: true, fullName: true, email: true, profileImage: true } },
            },
          },
          course: { select: { courseId: true, courseName: true } },
          batch: { select: { batchId: true, batchName: true } },
          reviewer: { select: { userId: true, fullName: true } },
        },
      }),
      prisma.studentFeedback.count({ where }),
    ]);

    return {
      items,
      total,
      page: Number(page),
      limit: Number(limit),
      totalPages: Math.ceil(total / take) || 1,
    };
  }

  /**
   * Compute aggregate feedback statistics for admin dashboard
   */
  async getFeedbackStats() {
    const [
      totalCount,
      pendingCount,
      reviewedCount,
      resolvedCount,
      archivedCount,
      ratingAggregate,
      ratingsGroup,
    ] = await Promise.all([
      prisma.studentFeedback.count(),
      prisma.studentFeedback.count({ where: { status: "PENDING" } }),
      prisma.studentFeedback.count({ where: { status: "REVIEWED" } }),
      prisma.studentFeedback.count({ where: { status: "RESOLVED" } }),
      prisma.studentFeedback.count({ where: { status: "ARCHIVED" } }),
      prisma.studentFeedback.aggregate({
        _avg: { rating: true },
        _count: { rating: true },
      }),
      prisma.studentFeedback.groupBy({
        by: ["rating"],
        _count: { rating: true },
      }),
    ]);

    const ratingDistribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    ratingsGroup.forEach((r) => {
      ratingDistribution[r.rating] = r._count.rating;
    });

    const averageRating = ratingAggregate._avg.rating
      ? Number(ratingAggregate._avg.rating.toFixed(1))
      : 5.0;

    return {
      totalCount,
      pendingCount,
      reviewedCount,
      resolvedCount,
      archivedCount,
      averageRating,
      ratingDistribution,
    };
  }

  /**
   * Update feedback review status and response
   */
  async updateFeedbackReview(feedbackId, { status, adminResponse, reviewedBy, reviewedAt }) {
    return prisma.studentFeedback.update({
      where: { feedbackId: Number(feedbackId) },
      data: {
        ...(status && { status }),
        ...(adminResponse !== undefined && { adminResponse }),
        ...(reviewedBy && { reviewedBy: Number(reviewedBy) }),
        reviewedAt: reviewedAt || new Date(),
      },
      include: {
        student: {
          include: {
            user: { select: { userId: true, fullName: true, email: true } },
          },
        },
        reviewer: { select: { userId: true, fullName: true } },
      },
    });
  }

  /**
   * Fetch available enrolled targets (courses, batches, materials, exams) for a student
   */
  async findStudentAvailableTargets(studentId) {
    const enrollments = await prisma.enrollment.findMany({
      where: {
        studentId: Number(studentId),
        status: "ACTIVE",
      },
      include: {
        batch: {
          include: {
            course: {
              select: { courseId: true, courseName: true },
            },
            lectureMaterials: {
              where: { status: "ACTIVE" },
              select: { materialId: true, title: true, materialType: true },
            },
            exams: {
              where: { status: "PUBLISHED" },
              select: { examId: true, title: true, examType: true },
            },
          },
        },
      },
    });

    const coursesMap = new Map();
    const lectures = [];
    const quizzes = [];

    for (const enr of enrollments) {
      const course = enr.batch?.course;
      const batch = enr.batch;
      if (!course) continue;

      if (!coursesMap.has(course.courseId)) {
        coursesMap.set(course.courseId, {
          courseId: course.courseId,
          courseName: course.courseName,
          batchId: batch.batchId,
          batchName: batch.batchName,
        });
      }

      if (batch.lectureMaterials) {
        batch.lectureMaterials.forEach((mat) => {
          lectures.push({
            materialId: mat.materialId,
            title: mat.title,
            materialType: mat.materialType,
            courseId: course.courseId,
            courseName: course.courseName,
          });
        });
      }

      if (batch.exams) {
        batch.exams.forEach((ex) => {
          quizzes.push({
            examId: ex.examId,
            title: ex.title,
            examType: ex.examType,
            courseId: course.courseId,
            courseName: course.courseName,
          });
        });
      }
    }

    return {
      courses: Array.from(coursesMap.values()),
      lectures,
      quizzes,
    };
  }

  /**
   * Atomically update status for multiple feedbacks
   * @param {number[]} feedbackIds
   * @param {string} status
   * @param {number} [adminUserId]
   */
  async bulkUpdateFeedbackStatus(feedbackIds, status, adminUserId) {
    const res = await prisma.studentFeedback.updateMany({
      where: { feedbackId: { in: feedbackIds.map(Number) } },
      data: {
        status,
        ...(adminUserId && { reviewedBy: Number(adminUserId) }),
        reviewedAt: new Date(),
      },
    });

    return {
      count: res.count,
      updatedIds: feedbackIds,
      status,
    };
  }

  /**
   * Atomically delete multiple feedbacks
   * @param {number[]} feedbackIds
   */
  async bulkDeleteFeedback(feedbackIds) {
    const res = await prisma.studentFeedback.deleteMany({
      where: { feedbackId: { in: feedbackIds.map(Number) } },
    });

    return {
      count: res.count,
      deletedIds: feedbackIds,
    };
  }
}

module.exports = new FeedbackRepository();
