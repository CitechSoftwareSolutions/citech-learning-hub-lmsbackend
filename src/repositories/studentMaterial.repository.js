const prisma = require("../config/db");

/**
 * The enrollment rule that decides what a student may open.
 *
 * Identical to the rule used by student recordings and announcements: the
 * enrollment must be switched on and not suspended. Kept here so the materials
 * feature cannot drift from the others.
 */
const ACTIVE_ENROLLMENT = {
  accessStatus: "OPEN",
  status: { in: ["ACTIVE", "COMPLETED"] },
};

/**
 * Delivery formats owned by the Materials module. VIDEO is deliberately absent:
 * those rows belong to Recordings and must never surface here.
 */
const STUDENT_MATERIAL_TYPES = ["PDF", "DOCUMENT", "IMAGE", "LINK", "TEXT"];

/**
 * The batches a student can currently open.
 * @param {number} studentId
 * @returns {Promise<number[]>}
 */
async function accessibleBatchIds(studentId) {
  const enrollments = await prisma.enrollment.findMany({
    where: { ...ACTIVE_ENROLLMENT, studentId },
    select: { batchId: true },
  });
  return enrollments.map((e) => e.batchId);
}

/**
 * The batches a student can currently open, with the team they belong to in each.
 * @param {number} studentId
 * @returns {Promise<Array<{ batchId: number, team: string }>>}
 */
async function accessibleEnrollments(studentId) {
  return await prisma.enrollment.findMany({
    where: { ...ACTIVE_ENROLLMENT, studentId },
    select: { batchId: true, team: true },
  });
}

/**
 * The where-clause describing every material a student may see.
 *
 * Mirrors the recordings rule with the type axis inverted, and hides anything
 * past its access deadline. Within each batch, a material is visible when it is
 * aimed at everyone (empty audience) or at the student's own team there.
 *
 * Plain batch ids carry no team, so for those only everyone-materials match:
 * an unknown team fails closed rather than open.
 *
 * @param {Array<number|{ batchId: number, team?: string|null }>} enrollments
 * @param {Date} now
 * @returns {object}
 */
function studentVisibleWhere(enrollments, now) {
  const scopes = enrollments.map((e) => (typeof e === "number" ? { batchId: e, team: null } : e));
  const batchIds = scopes.map((e) => e.batchId);

  return {
    materialType: { in: STUDENT_MATERIAL_TYPES },
    status: "ACTIVE",
    visibility: "VISIBLE",
    batchId: { in: batchIds },
    OR: [{ deadlineAt: null }, { deadlineAt: { gt: now } }],
    // Kept under AND so filters that set batchId or OR on this clause cannot
    // drop the team rule.
    AND: [
      {
        OR: scopes.map(({ batchId, team }) =>
          team
            ? {
                batchId,
                OR: [{ audienceTeams: { isEmpty: true } }, { audienceTeams: { has: team } }],
              }
            : { batchId, audienceTeams: { isEmpty: true } }
        ),
      },
    ],
  };
}

const MATERIAL_INCLUDE = {
  module: {
    select: {
      moduleId: true,
      moduleName: true,
      moduleOrder: true,
      courseId: true,
    },
  },
  batch: {
    select: {
      batchId: true,
      batchName: true,
      courseId: true,
      course: { select: { courseId: true, courseName: true } },
    },
  },
};

/**
 * Paginated materials a student may open.
 * @param {object} params
 * @returns {Promise<{ total: number, materials: object[] }>}
 */
async function getStudentMaterials({ where, skip, take, orderBy }) {
  const [total, materials] = await Promise.all([
    prisma.lectureMaterial.count({ where }),
    prisma.lectureMaterial.findMany({
      where,
      orderBy: orderBy || [{ uploadedAt: "desc" }],
      ...(skip !== undefined && { skip }),
      ...(take !== undefined && { take }),
      include: MATERIAL_INCLUDE,
    }),
  ]);

  return { total, materials };
}

/**
 * One material, but only if the student may open it.
 *
 * findFirst with the full visibility clause means an id the student has no
 * claim to simply returns null, so a guessed id cannot confirm a material
 * exists.
 *
 * @param {number} materialId
 * @param {object} visibleWhere
 * @returns {Promise<object|null>}
 */
async function getStudentMaterialById(materialId, visibleWhere) {
  return await prisma.lectureMaterial.findFirst({
    where: { materialId, ...visibleWhere },
    include: MATERIAL_INCLUDE,
  });
}

/**
 * How many visible materials sit in each week, for one set of filters.
 *
 * Grouped in the database rather than counted from a page of results, so the
 * week rail is complete even when the materials themselves are paginated.
 *
 * @param {object} where
 * @returns {Promise<Array<{ weekNumber: number|null, count: number }>>}
 */
async function getWeekSummary(where) {
  const rows = await prisma.lectureMaterial.groupBy({
    by: ["weekNumber"],
    where,
    _count: { _all: true },
  });

  return rows
    .map((row) => ({ weekNumber: row.weekNumber ?? null, count: row._count._all }))
    .sort((a, b) => {
      // Unfiled materials sort after every numbered week.
      if (a.weekNumber === null) return 1;
      if (b.weekNumber === null) return -1;
      return a.weekNumber - b.weekNumber;
    });
}

/**
 * How many visible materials each batch holds, so the course picker can show a
 * count without loading the materials themselves.
 *
 * @param {object} where
 * @returns {Promise<Map<number, number>>}
 */
async function getBatchMaterialCounts(where) {
  const rows = await prisma.lectureMaterial.groupBy({
    by: ["batchId"],
    where,
    _count: { _all: true },
  });

  return new Map(rows.map((row) => [row.batchId, row._count._all]));
}

/**
 * The courses a student is enrolled in, with their batches.
 * Used to group the materials list and to drive the course filter.
 *
 * @param {number} studentId
 * @returns {Promise<object[]>}
 */
async function getEnrolledCourses(studentId) {
  const enrollments = await prisma.enrollment.findMany({
    where: { ...ACTIVE_ENROLLMENT, studentId },
    select: {
      batch: {
        select: {
          batchId: true,
          batchName: true,
          course: {
            select: { courseId: true, courseName: true, durationWeeks: true, coverImageKey: true },
          },
        },
      },
    },
    orderBy: { enrolledAt: "desc" },
  });

  return enrollments
    .map((e) => e.batch)
    .filter((b) => b && b.course);
}

/**
 * The student's progress rows for a set of materials, so the list can show
 * which ones have been opened.
 *
 * @param {number} studentId
 * @param {number[]} materialIds
 * @returns {Promise<Map<number, object>>}
 */
async function getProgressMap(studentId, materialIds) {
  if (materialIds.length === 0) return new Map();

  const rows = await prisma.materialProgress.findMany({
    where: { studentId, materialId: { in: materialIds } },
  });

  return new Map(rows.map((r) => [r.materialId, r]));
}

/**
 * Record that a student opened a material.
 *
 * Upsert keyed on the unique (studentId, materialId) pair, so repeated opens
 * update one row rather than accumulating history.
 *
 * @param {number} studentId
 * @param {number} materialId
 * @param {object} data
 * @returns {Promise<object>}
 */
async function upsertProgress(studentId, materialId, data = {}) {
  return await prisma.materialProgress.upsert({
    where: { studentId_materialId: { studentId, materialId } },
    create: {
      studentId,
      materialId,
      isCompleted: data.isCompleted ?? true,
      lastPage: data.lastPage ?? null,
    },
    update: {
      ...(data.isCompleted !== undefined && { isCompleted: data.isCompleted }),
      ...(data.lastPage !== undefined && { lastPage: data.lastPage }),
    },
  });
}

module.exports = {
  ACTIVE_ENROLLMENT,
  STUDENT_MATERIAL_TYPES,
  accessibleBatchIds,
  accessibleEnrollments,
  studentVisibleWhere,
  getStudentMaterials,
  getStudentMaterialById,
  getEnrolledCourses,
  getWeekSummary,
  getBatchMaterialCounts,
  getProgressMap,
  upsertProgress,
};
