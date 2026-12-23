const prisma = require("../config/db");

/**
 * Create a new course record with optional delivery options and payment options in a transaction
 * @param {object} courseData
 * @param {Array<object>} [deliveryOptions]
 * @param {Array<object>} [paymentOptions]
 * @param {object} [initialBatchData]
 * @param {Array<object>} [initialSessions]
 * @param {Array<object>} [initialExams]
 * @param {Array<object>} [initialModules]
 * @param {object} [initialOffer] limited-time offer to launch with: { label, startsAt, endsAt, prices, createdBy }
 * @returns {Promise<object>}
 */
async function createCourseWithRelations(courseData, deliveryOptions = [], paymentOptions = [], initialBatchData = null, initialSessions = [], initialExams = [], initialModules = [], initialOffer = null) {
  return await prisma.$transaction(async (tx) => {
    // 1. Create course
    const course = await tx.course.create({
      data: courseData,
    });

    // 2. Create delivery options
    if (deliveryOptions && deliveryOptions.length > 0) {
      await tx.courseDeliveryOption.createMany({
        data: deliveryOptions.map((opt) => ({
          courseId: course.courseId,
          format: opt.format || "ONLINE",
          mode: opt.mode,
          price: opt.price,
          isActive: opt.isActive !== undefined ? opt.isActive : true,
        })),
      });
    }

    // 3. Create payment options
    if (paymentOptions && paymentOptions.length > 0) {
      await tx.coursePaymentOption.createMany({
        data: paymentOptions.map((opt) => ({
          courseId: course.courseId,
          paymentType: opt.paymentType,
          isEnabled: opt.isEnabled !== undefined ? opt.isEnabled : true,
        })),
      });
    }

    // 4. Optionally create initial batch
    let batch = null;
    if (initialBatchData) {
      batch = await tx.batch.create({
        data: {
          ...initialBatchData,
          courseId: course.courseId,
        },
      });

      // Create initial sessions if provided
      if (initialSessions && initialSessions.length > 0) {
        await tx.courseSession.createMany({
          data: initialSessions.map((s, idx) => ({
            batchId: batch.batchId,
            sessionNumber: s.sessionNumber || idx + 1,
            title: s.title || `Week ${idx + 1} Session`,
            scheduledStartAt: s.scheduledStartAt,
            scheduledEndAt: s.scheduledEndAt,
            timezone: s.timezone || "UTC",
            liveUrl: s.liveUrl || null,
            status: "SCHEDULED",
          })),
        });
      }

      // Create initial exams if provided
      if (initialExams && initialExams.length > 0) {
        for (const exam of initialExams) {
          await tx.exam.create({
            data: {
              batchId: batch.batchId,
              title: exam.title,
              examType: exam.examType,
              startAt: exam.startAt,
              endAt: exam.endAt,
              totalMarks: exam.totalMarks,
              passMarks: exam.passMarks,
              durationMins: exam.durationMins,
              status: exam.status,
              createdBy: exam.createdBy,
            },
          });
        }
      }
    }

    // 6. Optionally create initial modules
    if (initialModules && initialModules.length > 0) {
      await tx.module.createMany({
        data: initialModules.map((m, idx) => ({
          courseId: course.courseId,
          moduleName: m.moduleName,
          moduleOrder: m.moduleOrder || idx + 1,
          description: m.description || null,
          status: m.status || "ACTIVE",
          bannerImageUrl: m.bannerImageUrl || null,
          curriculumText: m.curriculumText || null,
          curriculumPdfUrl: m.curriculumPdfUrl || null,
        })),
      });
    }

    // 7. Optionally create the launch offer (a new course has no other offer to overlap)
    if (initialOffer) {
      await tx.courseOffer.create({
        data: {
          courseId: course.courseId,
          label: initialOffer.label,
          startsAt: initialOffer.startsAt,
          endsAt: initialOffer.endsAt,
          createdBy: initialOffer.createdBy || null,
          prices: { create: initialOffer.prices },
        },
      });
    }

    // Retrieve the complete course with relations
    return await tx.course.findUnique({
      where: { courseId: course.courseId },
      include: {
        deliveryOptions: true,
        paymentOptions: true,
        offers: { include: { prices: true } },
        modules: {
          orderBy: { moduleOrder: "asc" },
        },
        batches: {
          include: {
            courseSessions: {
              orderBy: { sessionNumber: "asc" },
            },
            exams: {
              orderBy: { startAt: "asc" },
            },
          },
        },
      },
    });
  }, {
    maxWait: 15000,
    timeout: 30000,
  });
}

/**
 * Create a simple course record (legacy support)
 * @param {object} courseData
 * @returns {Promise<object>}
 */
async function createCourse(courseData) {
  return await prisma.course.create({
    data: courseData,
    include: {
      deliveryOptions: true,
      paymentOptions: true,
    },
  });
}

/**
 * The course's running or upcoming limited-time offer (at most one, as offers cannot overlap).
 * Built per call because it depends on the current time.
 */
function currentOfferInclude() {
  return {
    where: { cancelledAt: null, endsAt: { gt: new Date() } },
    orderBy: { startsAt: "asc" },
    take: 1,
    include: { prices: true },
  };
}

/**
 * Retrieve courses matching query filters and ordering
 * @param {object} options
 * @param {object} [options.where]
 * @param {object} [options.orderBy]
 * @returns {Promise<Array<object>>}
 */
async function getCourses({ where = {}, orderBy = { createdAt: "desc" } } = {}) {
  return await prisma.course.findMany({
    where,
    orderBy,
    include: {
      deliveryOptions: true,
      paymentOptions: true,
      modules: {
        orderBy: { moduleOrder: "asc" },
      },
      batches: {
        select: {
          batchId: true,
          batchName: true,
          batchType: true,
          status: true,
          startDate: true,
          endDate: true,
          capacity: true,
        },
      },
      offers: currentOfferInclude(),
      _count: {
        select: { batches: true, modules: true },
      },
    },
  });
}

/**
 * Retrieve all courses with optional filtering (alias for getCourses)
 * @param {object} filters
 * @returns {Promise<Array>}
 */
async function getAllCourses(filters = {}) {
  const where = {};
  if (filters.status) where.status = filters.status;
  if (filters.search) {
    where.courseName = { contains: filters.search, mode: "insensitive" };
  }
  return await getCourses({ where });
}

/**
 * Retrieve a single course by its ID with full relations
 * @param {number} courseId
 * @returns {Promise<object|null>}
 */
async function getCourseById(courseId) {
  return await prisma.course.findUnique({
    where: {
      courseId: Number(courseId),
    },
    include: {
      deliveryOptions: true,
      paymentOptions: true,
      modules: {
        orderBy: { moduleOrder: "asc" },
      },
      batches: {
        include: {
          courseSessions: {
            orderBy: { sessionNumber: "asc" },
          },
          exams: {
            orderBy: { startAt: "asc" },
          },
        },
      },
      discountOffers: true,
      offers: currentOfferInclude(),
      _count: {
        select: { batches: true, modules: true },
      },
    },
  });
}

/**
 * Update an existing course record
 * @param {number} courseId
 * @param {object} courseData
 * @param {Array<object>} [deliveryOptions]
 * @param {Array<object>} [paymentOptions]
 * @returns {Promise<object>}
 */
async function updateCourse(courseId, courseData, deliveryOptions = null, paymentOptions = null) {
  return await prisma.$transaction(async (tx) => {
    if (Object.keys(courseData).length > 0) {
      await tx.course.update({
        where: { courseId },
        data: courseData,
      });
    }

    // A free course has nothing to discount: end its running and scheduled offers
    if (courseData.isFree === true) {
      await tx.courseOffer.updateMany({
        where: { courseId, cancelledAt: null, endsAt: { gt: new Date() } },
        data: { cancelledAt: new Date() },
      });
    }

    // Update delivery options if specified
    if (deliveryOptions !== null) {
      await tx.courseDeliveryOption.deleteMany({
        where: { courseId },
      });
      if (deliveryOptions.length > 0) {
        await tx.courseDeliveryOption.createMany({
          data: deliveryOptions.map((opt) => ({
            courseId,
            format: opt.format || "ONLINE",
            mode: opt.mode,
            price: opt.price,
            isActive: opt.isActive !== undefined ? opt.isActive : true,
          })),
        });
      }
    }

    // Update payment options if specified
    if (paymentOptions !== null) {
      await tx.coursePaymentOption.deleteMany({
        where: { courseId },
      });
      if (paymentOptions.length > 0) {
        await tx.coursePaymentOption.createMany({
          data: paymentOptions.map((opt) => ({
            courseId,
            paymentType: opt.paymentType,
            isEnabled: opt.isEnabled !== undefined ? opt.isEnabled : true,
          })),
        });
      }
    }

    return await tx.course.findUnique({
      where: { courseId },
      include: {
        deliveryOptions: true,
        paymentOptions: true,
        batches: {
          include: {
            courseSessions: {
              orderBy: { sessionNumber: "asc" },
            },
            exams: {
              orderBy: { startAt: "asc" },
            },
          },
        },
      },
    });
  }, {
    maxWait: 15000,
    timeout: 30000,
  });
}

/**
 * Delete a course by ID
 * @param {number} courseId
 * @returns {Promise<object>}
 */
async function deleteCourse(courseId) {
  return await prisma.course.delete({
    where: {
      courseId: Number(courseId),
    },
  });
}

/**
 * Get course with counts of related dependent records
 * @param {number} courseId
 * @returns {Promise<object|null>}
 */
async function getCourseWithDependencyCounts(courseId) {
  return await prisma.course.findUnique({
    where: { courseId: Number(courseId) },
    select: {
      courseId: true,
      courseName: true,
      _count: {
        select: {
          batches: true,
          modules: true,
          questionBank: true,
          paymentPlans: true,
          lecturerAssignments: true,
        },
      },
    },
  });
}

/**
 * Get all modules for a course, ordered by moduleOrder
 * @param {number} courseId
 * @returns {Promise<Array>}
 */
async function getModulesByCourseId(courseId) {
  return await prisma.module.findMany({
    where: { courseId: Number(courseId) },
    orderBy: { moduleOrder: "asc" },
  });
}

/**
 * Create a new module for a course
 * @param {number} courseId
 * @param {object} data
 * @returns {Promise<object>}
 */
async function createModule(courseId, data) {
  return await prisma.module.create({
    data: {
      courseId: Number(courseId),
      moduleName: data.moduleName,
      moduleOrder: data.moduleOrder,
      description: data.description ?? null,
      status: data.status || "ACTIVE",
      bannerImageUrl: data.bannerImageUrl ?? null,
      curriculumText: data.curriculumText ?? null,
      curriculumPdfUrl: data.curriculumPdfUrl ?? null,
    },
  });
}

/**
 * Update a module — verifies course ownership before updating
 * @param {number} moduleId
 * @param {number} courseId
 * @param {object} data
 * @returns {Promise<object>}
 */
async function updateModule(moduleId, courseId, data) {
  // Verify the module belongs to this course
  const existing = await prisma.module.findFirst({
    where: { moduleId: Number(moduleId), courseId: Number(courseId) },
  });
  if (!existing) return null;

  return await prisma.module.update({
    where: { moduleId: Number(moduleId) },
    data: {
      ...(data.moduleName !== undefined && { moduleName: data.moduleName }),
      ...(data.moduleOrder !== undefined && { moduleOrder: data.moduleOrder }),
      ...(data.description !== undefined && { description: data.description }),
      ...(data.status !== undefined && { status: data.status }),
      ...(data.bannerImageUrl !== undefined && { bannerImageUrl: data.bannerImageUrl }),
      ...(data.curriculumText !== undefined && { curriculumText: data.curriculumText }),
      ...(data.curriculumPdfUrl !== undefined && { curriculumPdfUrl: data.curriculumPdfUrl }),
    },
  });
}

/**
 * Delete a module — verifies course ownership
 * @param {number} moduleId
 * @param {number} courseId
 * @returns {Promise<object|null>}
 */
async function deleteModule(moduleId, courseId) {
  const existing = await prisma.module.findFirst({
    where: { moduleId: Number(moduleId), courseId: Number(courseId) },
  });
  if (!existing) return null;

  return await prisma.module.delete({
    where: { moduleId: Number(moduleId) },
  });
}

/**
 * Get the next module order number for a course
 * @param {number} courseId
 * @returns {Promise<number>}
 */
async function getNextModuleOrder(courseId) {
  const last = await prisma.module.findFirst({
    where: { courseId: Number(courseId) },
    orderBy: { moduleOrder: "desc" },
    select: { moduleOrder: true },
  });
  return last ? last.moduleOrder + 1 : 1;
}

/**
 * The fields needed to manage a course's cover image and free-course sharing
 * @param {number} courseId
 * @returns {Promise<object|null>}
 */
async function getCourseSharingInfo(courseId) {
  return await prisma.course.findUnique({
    where: { courseId: Number(courseId) },
    select: {
      courseId: true,
      courseName: true,
      description: true,
      status: true,
      isFree: true,
      coverImageKey: true,
    },
  });
}

/**
 * Set (or clear, with null) a course's cover image key
 * @param {number} courseId
 * @param {string|null} coverImageKey
 * @returns {Promise<object>}
 */
async function setCourseCoverKey(courseId, coverImageKey) {
  return await prisma.course.update({
    where: { courseId: Number(courseId) },
    data: { coverImageKey },
    select: { courseId: true, coverImageKey: true },
  });
}

/**
 * Active free courses as shown on the public, no-login free-courses page.
 *
 * Selects only what an anonymous visitor may see: no prices, payment plans,
 * capacities or raw storage URLs. Sessions are the upcoming, non-cancelled
 * ones of active batches, since those are what a visitor can join.
 *
 * @param {object} [options]
 * @param {number} [options.courseId] limit to one course
 * @returns {Promise<Array<object>>}
 */
async function getPublicFreeCourses({ courseId } = {}) {
  const now = new Date();
  return await prisma.course.findMany({
    where: {
      isFree: true,
      status: "ACTIVE",
      ...(courseId !== undefined && { courseId: Number(courseId) }),
    },
    orderBy: { createdAt: "desc" },
    select: {
      courseId: true,
      courseName: true,
      description: true,
      durationWeeks: true,
      coverImageKey: true,
      createdAt: true,
      modules: {
        where: { status: "ACTIVE" },
        orderBy: { moduleOrder: "asc" },
        select: {
          moduleId: true,
          moduleName: true,
          moduleOrder: true,
          description: true,
          curriculumText: true,
        },
      },
      batches: {
        where: { status: "ACTIVE" },
        orderBy: { startDate: "asc" },
        select: {
          batchId: true,
          batchName: true,
          startDate: true,
          endDate: true,
          courseSessions: {
            where: { status: { not: "CANCELLED" }, scheduledEndAt: { gte: now } },
            orderBy: { scheduledStartAt: "asc" },
            take: 20,
            select: {
              sessionId: true,
              sessionNumber: true,
              title: true,
              scheduledStartAt: true,
              scheduledEndAt: true,
              timezone: true,
              liveUrl: true,
              status: true,
            },
          },
        },
      },
    },
  });
}

/**
 * Active courses, paid and free, as listed on the public course catalogue that
 * partner sites read. Selects marketing fields only: no batches, sessions,
 * live links, enrollments or payment records.
 *
 * @param {object} [options]
 * @param {number} [options.courseId] limit to one course
 * @returns {Promise<Array<object>>}
 */
async function getPublicCatalogueCourses({ courseId } = {}) {
  const now = new Date();
  return await prisma.course.findMany({
    where: {
      status: "ACTIVE",
      ...(courseId !== undefined && { courseId: Number(courseId) }),
    },
    // Featured courses first (most recently featured on top), then newest
    orderBy: [{ isFeatured: "desc" }, { featuredAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    select: {
      courseId: true,
      courseName: true,
      courseCode: true,
      category: true,
      description: true,
      durationWeeks: true,
      currencyCode: true,
      isFree: true,
      isFeatured: true,
      coverImageKey: true,
      createdAt: true,
      // Only the offer running right now; scheduled ones stay private until they start
      offers: {
        where: { cancelledAt: null, startsAt: { lte: now }, endsAt: { gt: now } },
        take: 1,
        select: {
          offerId: true,
          label: true,
          startsAt: true,
          endsAt: true,
          cancelledAt: true,
          offerType: true,
          seatLimit: true,
          fullPaymentOnly: true,
          _count: { select: { enrollments: { where: { priceLockedAt: { not: null } } } } },
          prices: { select: { format: true, mode: true, offerPrice: true } },
        },
      },
      paymentOptions: { select: { paymentType: true, isEnabled: true } },
      modules: {
        where: { status: "ACTIVE" },
        orderBy: { moduleOrder: "asc" },
        select: {
          moduleName: true,
          moduleOrder: true,
        },
      },
      deliveryOptions: {
        where: { isActive: true },
        orderBy: [{ format: "asc" }, { mode: "asc" }],
        select: {
          format: true,
          mode: true,
          price: true,
        },
      },
    },
  });
}

module.exports = {
  createCourse,
  createCourseWithRelations,
  getCourses,
  getAllCourses,
  getCourseById,
  updateCourse,
  deleteCourse,
  getCourseWithDependencyCounts,
  getModulesByCourseId,
  createModule,
  updateModule,
  deleteModule,
  getNextModuleOrder,
  getCourseSharingInfo,
  setCourseCoverKey,
  getPublicFreeCourses,
  getPublicCatalogueCourses,
};
