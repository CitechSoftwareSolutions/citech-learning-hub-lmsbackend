const prisma = require("../config/db");

/**
 * Create a new batch record in the database
 * @param {object} batchData
 * @returns {Promise<object>}
 */
async function createBatch(batchData) {
  return await prisma.batch.create({
    data: batchData,
  });
}

/**
 * Retrieve a course by courseId to verify existence
 * @param {number} courseId
 * @returns {Promise<object|null>}
 */
async function getCourseById(courseId) {
  return await prisma.course.findUnique({
    where: {
      courseId,
    },
  });
}

/**
 * Retrieve batches matching query filters and ordering
 * @param {object} options
 * @param {object} [options.where]
 * @param {object} [options.orderBy]
 * @returns {Promise<Array<object>>}
 */
async function getBatches({ where = {}, orderBy = { createdAt: "desc" } } = {}) {
  return await prisma.batch.findMany({
    where,
    orderBy,
    include: {
      course: {
        select: {
          courseId: true,
          courseName: true,
        },
      },
      _count: { select: { enrollments: { where: { status: { in: ["ACTIVE", "SUSPENDED"] } } } } },
    },
  });
}

/**
 * Retrieve a single batch by ID
 * @param {number} batchId
 * @returns {Promise<object|null>}
 */
async function getBatchById(batchId) {
  return await prisma.batch.findUnique({
    where: {
      batchId,
    },
    include: {
      course: {
        select: {
          courseId: true,
          courseName: true,
          price: true,
          durationWeeks: true,
          status: true,
        },
      },
      _count: { select: { enrollments: { where: { status: { in: ["ACTIVE", "SUSPENDED"] } } } } },
    },
  });
}

/**
 * Retrieve a student by studentId with user profile
 * @param {number} studentId
 * @returns {Promise<object|null>}
 */
async function getStudentById(studentId) {
  return await prisma.student.findUnique({
    where: {
      studentId,
    },
    include: {
      user: {
        select: {
          userId: true,
          fullName: true,
          email: true,
          role: true,
          status: true,
        },
      },
    },
  });
}

/**
 * Retrieve a student by their student code (e.g. STU-2026-0001) with user profile.
 * An exact match wins; otherwise the code is matched ignoring case, so "stu-2026-0001" still finds them.
 * @param {string} studentCode
 * @returns {Promise<object|null>}
 */
async function getStudentByCode(studentCode) {
  const include = {
    user: {
      select: {
        userId: true,
        fullName: true,
        email: true,
        role: true,
        status: true,
      },
    },
  };
  const exact = await prisma.student.findUnique({ where: { studentCode }, include });
  if (exact) return exact;
  return await prisma.student.findFirst({
    where: { studentCode: { equals: studentCode, mode: "insensitive" } },
    include,
  });
}

/**
 * Retrieve an existing enrollment by studentId and batchId
 * @param {number} studentId
 * @param {number} batchId
 * @returns {Promise<object|null>}
 */
async function getBatchEnrollment(studentId, batchId) {
  return await prisma.enrollment.findUnique({
    where: {
      studentId_batchId: {
        studentId,
        batchId,
      },
    },
  });
}

/**
 * Count active/occupying enrollments for a batch
 * @param {number} batchId
 * @returns {Promise<number>}
 */
async function countBatchActiveEnrollments(batchId) {
  return await prisma.enrollment.count({
    where: {
      batchId,
      status: {
        in: ["ACTIVE", "SUSPENDED"],
      },
    },
  });
}

/**
 * Create a new enrollment record (assign student to batch)
 * @param {object} enrollmentData
 * @returns {Promise<object>}
 */
async function createEnrollment(enrollmentData) {
  return await prisma.enrollment.create({
    data: enrollmentData,
  });
}

/**
 * Set the fields of a batch that can be edited after creation
 * @param {number} batchId
 * @param {object} data
 * @returns {Promise<object>}
 */
async function updateBatch(batchId, data) {
  return await prisma.batch.update({ where: { batchId }, data });
}

/**
 * Students registered in a batch (any enrolment that is not suspended), with the email to reach them on
 * @param {number} batchId
 * @returns {Promise<Array<{email: string, fullName: string}>>}
 */
async function listBatchContacts(batchId) {
  const enrollments = await prisma.enrollment.findMany({
    where: { batchId, status: { in: ["ACTIVE", "COMPLETED"] }, student: { user: { status: "ACTIVE" } } },
    select: { student: { select: { user: { select: { email: true, fullName: true } } } } },
  });
  return enrollments.map((e) => e.student.user);
}

/**
 * Delete a batch by ID
 * @param {number} batchId
 * @returns {Promise<object>}
 */
async function deleteBatch(batchId) {
  return await prisma.batch.delete({
    where: {
      batchId,
    },
  });
}

/**
 * Get batch with counts of related dependent records
 * @param {number} batchId
 * @returns {Promise<object|null>}
 */
async function getBatchWithDependencyCounts(batchId) {
  return await prisma.batch.findUnique({
    where: { batchId },
    select: {
      batchId: true,
      batchName: true,
      _count: {
        select: {
          enrollments: true,
          lectureMaterials: true,
          exams: true,
          assignments: true,
          attendanceSessions: true,
          lecturerAssignments: true,
        },
      },
    },
  });
}

module.exports = {
  createBatch,
  getCourseById,
  getBatches,
  getBatchById,
  getStudentById,
  getStudentByCode,
  getBatchEnrollment,
  countBatchActiveEnrollments,
  createEnrollment,
  updateBatch,
  listBatchContacts,
  deleteBatch,
  getBatchWithDependencyCounts,
};
