const prisma = require("../config/db");

/**
 * Evaluates payment deadline compliance and calculates allowed access time windows for a student.
 * 
 * CORE RULES:
 * 1. Previously PAID periods remain 100% permanently accessible (all materials/recordings within paid intervals).
 * 2. If an installment passes its deadline (dueDate < now) and is NOT paid:
 *    - All content created/scheduled beyond the last paid installment window is locked.
 * 3. As soon as the installment is paid or waived, content for that period is immediately unlocked.
 * 
 * @param {number} studentId
 * @returns {Promise<{
 *   hasOverduePayment: boolean,
 *   isFullyLocked: boolean,
 *   allowedCutoffDateByCourse: Record<number, string | null>, // courseId -> ISO string or null (null = full access)
 *   allowedCutoffDateByBatch: Record<number, string | null>,  // batchId -> ISO string or null
 *   overdueInstallments: Array<{
 *     installmentId: number,
 *     installmentNo: number,
 *     amountDue: number,
 *     dueDate: string,
 *     status: string,
 *     courseId: number,
 *     courseName: string,
 *     batchId: number,
 *     batchName: string,
 *     enrollmentId: number
 *   }>
 * }>}
 */
async function evaluateStudentAccess(studentId) {
  if (!studentId || isNaN(Number(studentId))) {
    return {
      hasOverduePayment: false,
      isFullyLocked: false,
      allowedCutoffDateByCourse: {},
      allowedCutoffDateByBatch: {},
      overdueInstallments: [],
    };
  }

  const numericStudentId = Number(studentId);

  // Fetch all student enrollments with course, batch, payment installments, and plans
  const student = await prisma.student.findUnique({
    where: { studentId: numericStudentId },
    include: {
      enrollments: {
        include: {
          batch: {
            include: {
              course: true,
            },
          },
          paymentInstallments: {
            include: {
              plan: true,
            },
            orderBy: { installmentNo: "asc" },
          },
        },
      },
    },
  });

  if (!student || !student.enrollments || student.enrollments.length === 0) {
    return {
      hasOverduePayment: false,
      isFullyLocked: false,
      allowedCutoffDateByCourse: {},
      allowedCutoffDateByBatch: {},
      overdueInstallments: [],
    };
  }

  const now = new Date();
  const overdueInstallments = [];
  const allowedCutoffDateByCourse = {};
  const allowedCutoffDateByBatch = {};
  let hasAnyOverdue = false;
  let isFullyLocked = false;

  for (const enrollment of student.enrollments) {
    const courseId = enrollment.batch?.courseId || enrollment.batch?.course?.courseId;
    const batchId = enrollment.batchId;
    const courseName = enrollment.batch?.course?.courseName || "Course";
    const batchName = enrollment.batch?.batchName || `Batch #${batchId}`;
    const installments = enrollment.paymentInstallments || [];

    if (installments.length === 0) {
      // Free / Scholarship / Legacy enrollment with no installment rows -> Unrestricted
      if (courseId) allowedCutoffDateByCourse[courseId] = null;
      if (batchId) allowedCutoffDateByBatch[batchId] = null;
      continue;
    }

    // Find the first unpaid installment that has passed its due date
    let firstOverdueIndex = -1;
    for (let i = 0; i < installments.length; i++) {
      const inst = installments[i];
      const isPaid = inst.status === "PAID" || inst.status === "WAIVED";
      const isOverdue = !isPaid && inst.dueDate && new Date(inst.dueDate) < now;

      if (isOverdue) {
        firstOverdueIndex = i;
        hasAnyOverdue = true;
        overdueInstallments.push({
          installmentId: inst.installmentId,
          installmentNo: inst.installmentNo,
          amountDue: Number(inst.amountDue),
          dueDate: inst.dueDate ? inst.dueDate.toISOString() : "",
          status: inst.status,
          courseId,
          courseName,
          batchId,
          batchName,
          enrollmentId: enrollment.enrollmentId,
        });
        break; // First overdue determines the cutoff
      }
    }

    if (firstOverdueIndex === -1) {
      // All due installments are paid on time!
      if (courseId) allowedCutoffDateByCourse[courseId] = null;
      if (batchId) allowedCutoffDateByBatch[batchId] = null;
    } else if (firstOverdueIndex === 0) {
      // 1st installment is overdue and unpaid -> Student has no paid period
      isFullyLocked = true;
      const initialCutoff = new Date(0).toISOString(); // 1970 (block all content)
      if (courseId) allowedCutoffDateByCourse[courseId] = initialCutoff;
      if (batchId) allowedCutoffDateByBatch[batchId] = initialCutoff;
    } else {
      // Installments 0 .. firstOverdueIndex - 1 are PAID!
      // The student has the right to access content up to the dueDate of the first overdue installment.
      const overdueInst = installments[firstOverdueIndex];
      const cutoffDate = overdueInst.dueDate
        ? overdueInst.dueDate.toISOString()
        : enrollment.batch?.startDate
        ? enrollment.batch.startDate.toISOString()
        : new Date().toISOString();

      if (courseId) allowedCutoffDateByCourse[courseId] = cutoffDate;
      if (batchId) allowedCutoffDateByBatch[batchId] = cutoffDate;
    }
  }

  return {
    hasOverduePayment: hasAnyOverdue,
    isFullyLocked,
    allowedCutoffDateByCourse,
    allowedCutoffDateByBatch,
    overdueInstallments,
  };
}

/**
 * Checks if a specific lecture material or recording is accessible for the student
 * based on its creation timestamp vs allowed cutoff date.
 * 
 * @param {object} material { materialId, batchId, courseId, uploadedAt, module }
 * @param {object} accessEval Result of evaluateStudentAccess(studentId)
 * @returns {{ isAccessible: boolean, lockReason: string | null }}
 */
function checkMaterialAccess(material, accessEval) {
  if (!accessEval || !accessEval.hasOverduePayment) {
    return { isAccessible: true, lockReason: null };
  }

  const batchId = material.batchId;
  const courseId = material.module?.courseId || material.courseId;

  // Check batch cutoff first, then course cutoff
  let cutoffIso = null;
  if (batchId && accessEval.allowedCutoffDateByBatch[batchId] !== undefined) {
    cutoffIso = accessEval.allowedCutoffDateByBatch[batchId];
  } else if (courseId && accessEval.allowedCutoffDateByCourse[courseId] !== undefined) {
    cutoffIso = accessEval.allowedCutoffDateByCourse[courseId];
  }

  // null cutoff means unrestricted access for this course/batch
  if (cutoffIso === null) {
    return { isAccessible: true, lockReason: null };
  }

  const cutoffTime = new Date(cutoffIso).getTime();
  const materialTime = material.uploadedAt ? new Date(material.uploadedAt).getTime() : 0;

  // If material was uploaded after the cutoff date of the unpaid installment period, it is locked!
  if (materialTime > cutoffTime) {
    return {
      isAccessible: false,
      lockReason: "PAYMENT_OVERDUE",
    };
  }

  return { isAccessible: true, lockReason: null };
}

/**
 * Unpaid installments whose deadline an admin has extended and that are still within
 * the extended deadline, so the student can be told when they now have to pay by.
 * The admin's note is internal and never included.
 * @param {number} studentId
 * @returns {Promise<Array<{installmentId: number, installmentNo: number, courseName: string|null, dueDate: string, originalDueDate: string|null}>>}
 */
async function listActiveExtensions(studentId) {
  if (!studentId || isNaN(Number(studentId))) return [];
  const paymentRepository = require("../repositories/payment.repository");
  const rows = await paymentRepository.findActiveExtensionsForStudent(Number(studentId));
  return rows.map((row) => ({
    installmentId: row.installmentId,
    installmentNo: row.installmentNo,
    courseName: row.enrollment?.batch?.course?.courseName ?? null,
    dueDate: row.dueDate.toISOString(),
    originalDueDate: row.originalDueDate ? row.originalDueDate.toISOString() : null,
  }));
}

module.exports = {
  evaluateStudentAccess,
  checkMaterialAccess,
  listActiveExtensions,
};
