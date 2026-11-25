const prisma = require("../config/db");

/**
 * Retrieve a module by ID with its parent courseId
 * @param {number} moduleId
 * @returns {Promise<object|null>}
 */
async function getModuleById(moduleId) {
  return await prisma.module.findUnique({
    where: {
      moduleId,
    },
    select: {
      moduleId: true,
      courseId: true,
      moduleName: true,
      status: true,
    },
  });
}

/**
 * Retrieve a batch by ID with its parent courseId
 * @param {number} batchId
 * @returns {Promise<object|null>}
 */
async function getBatchById(batchId) {
  return await prisma.batch.findUnique({
    where: {
      batchId,
    },
    select: {
      batchId: true,
      courseId: true,
      batchName: true,
      status: true,
    },
  });
}

/**
 * Retrieve a course by ID with the fields materials validate against.
 * @param {number} courseId
 * @returns {Promise<object|null>}
 */
async function getCourseById(courseId) {
  return await prisma.course.findUnique({
    where: {
      courseId,
    },
    select: {
      courseId: true,
      courseName: true,
      durationWeeks: true,
    },
  });
}

/**
 * Create a new LectureMaterial record
 * @param {object} materialData
 * @returns {Promise<object>}
 */
async function createMaterial(materialData) {
  return await prisma.lectureMaterial.create({
    data: materialData,
    include: {
      module: {
        select: {
          moduleId: true,
          moduleName: true,
          courseId: true,
        },
      },
      batch: {
        select: {
          batchId: true,
          batchName: true,
          courseId: true,
        },
      },
      uploader: {
        select: {
          userId: true,
          fullName: true,
          email: true,
          role: true,
        },
      },
    },
  });
}

/**
 * Create one copy of a material in each of several batches, atomically: either
 * every batch gets its copy or none does. The copies share one stored file.
 * @param {object} materialData - payload without batchId
 * @param {number[]} batchIds
 * @returns {Promise<Array<object>>}
 */
async function createMaterialsForBatches(materialData, batchIds) {
  return await prisma.$transaction(
    batchIds.map((batchId) =>
      prisma.lectureMaterial.create({
        data: { ...materialData, batchId },
        include: {
          module: { select: { moduleId: true, moduleName: true, courseId: true } },
          batch: { select: { batchId: true, batchName: true, courseId: true } },
          uploader: { select: { userId: true, fullName: true, email: true, role: true } },
        },
      })
    )
  );
}

/**
 * How many OTHER materials point at the same stored file. A file uploaded to
 * several batches at once is shared, so it may only be removed from storage
 * once no material uses it any more.
 * @param {string} fileUrl
 * @param {number} excludeMaterialId
 * @returns {Promise<number>}
 */
async function countOtherMaterialsUsingFile(fileUrl, excludeMaterialId) {
  if (!fileUrl) return 0;
  return await prisma.lectureMaterial.count({
    where: { fileUrl, materialId: { not: Number(excludeMaterialId) } },
  });
}

/**
 * Retrieve materials with filters and ordering
 * @param {object} options
 * @param {object} [options.where]
 * @param {object} [options.orderBy]
 * @param {number} [options.skip]
 * @param {number} [options.take]
 * @returns {Promise<{ total: number, materials: Array<object> }>}
 */
async function getMaterials({ where = {}, orderBy = { uploadedAt: "desc" }, skip, take } = {}) {
  const [total, materials] = await Promise.all([
    prisma.lectureMaterial.count({ where }),
    prisma.lectureMaterial.findMany({
      where,
      orderBy,
      ...(skip !== undefined && { skip }),
      ...(take !== undefined && { take }),
      include: {
        module: {
          select: {
            moduleId: true,
            moduleName: true,
            courseId: true,
          },
        },
        batch: {
          select: {
            batchId: true,
            batchName: true,
            courseId: true,
          },
        },
        uploader: {
          select: {
            userId: true,
            fullName: true,
            email: true,
          },
        },
      },
    }),
  ]);

  return { total, materials };
}

/**
 * Retrieve a single material by ID
 * @param {number} materialId
 * @returns {Promise<object|null>}
 */
async function getMaterialById(materialId) {
  return await prisma.lectureMaterial.findUnique({
    where: {
      materialId,
    },
    include: {
      module: {
        select: {
          moduleId: true,
          moduleName: true,
          courseId: true,
        },
      },
      batch: {
        select: {
          batchId: true,
          batchName: true,
          courseId: true,
        },
      },
      uploader: {
        select: {
          userId: true,
          fullName: true,
          email: true,
        },
      },
    },
  });
}

/**
 * Update an existing LectureMaterial record
 * @param {number} materialId
 * @param {object} data
 * @returns {Promise<object>}
 */
async function updateMaterial(materialId, data) {
  return await prisma.lectureMaterial.update({
    where: {
      materialId,
    },
    data,
    include: {
      module: {
        select: {
          moduleId: true,
          moduleName: true,
          courseId: true,
        },
      },
      batch: {
        select: {
          batchId: true,
          batchName: true,
          courseId: true,
        },
      },
      uploader: {
        select: {
          userId: true,
          fullName: true,
          email: true,
        },
      },
    },
  });
}

/**
 * Retrieve a single material by ID including dependency counts (LMS-MAT-05)
 * @param {number} materialId
 * @returns {Promise<object|null>}
 */
async function getMaterialWithDependencyCounts(materialId) {
  return await prisma.lectureMaterial.findUnique({
    where: {
      materialId,
    },
    include: {
      _count: {
        select: {
          materialProgress: true,
        },
      },
    },
  });
}

/**
 * Delete a LectureMaterial record from database (LMS-MAT-05)
 * @param {number} materialId
 * @returns {Promise<object>}
 */
async function deleteMaterial(materialId) {
  return await prisma.lectureMaterial.delete({
    where: {
      materialId,
    },
    include: {
      module: {
        select: {
          moduleId: true,
          moduleName: true,
          courseId: true,
        },
      },
      batch: {
        select: {
          batchId: true,
          batchName: true,
          courseId: true,
        },
      },
      uploader: {
        select: {
          userId: true,
          fullName: true,
          email: true,
        },
      },
    },
  });
}

module.exports = {
  createMaterialsForBatches,
  countOtherMaterialsUsingFile,
  getModuleById,
  getBatchById,
  getCourseById,
  createMaterial,
  getMaterials,
  getMaterialById,
  updateMaterial,
  getMaterialWithDependencyCounts,
  deleteMaterial,
};
