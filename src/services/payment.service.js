const crypto = require("crypto");
const paymentRepository = require("../repositories/payment.repository");
const coursePriceService = require("./coursePrice.service");
const { getGateway } = require("./paymentGateway.service");
const { ONLINE_PAYMENT_METHOD, PENDING_PAYMENT_TTL_MS } = require("../config/paymentConstants");
const {
  AppError,
  BadRequestError,
  NotFoundError,
  ConflictError,
  NotImplementedError,
  BadGatewayError,
} = require("../utils/errors");

/** Methods offered in filters and forms even before anyone has used them */
const STANDARD_PAYMENT_METHODS = ["Bank Transfer", "Card", "Cash", "Cheque", "Online"];

/** Sri Lanka has no daylight saving: UTC+05:30 all year */
const COLOMBO_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MAX_EXTENSION_DAYS = 120;
const MAX_NOTE_LENGTH = 500;

/**
 * The deadline an admin gives. Either `days` from today, or a calendar date
 * ("2026-10-28") or a full ISO time. A calendar date means the end of that day in
 * Sri Lanka, so "until the 28th" really does include the 28th.
 * @returns {Date}
 */
function resolveExtensionDate({ dueDate, days }, now = new Date()) {
  const endOfColomboDay = (y, m, d) => new Date(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}T23:59:59.999+05:30`);

  if (days !== undefined && days !== null && days !== "") {
    const n = Number(days);
    if (!Number.isInteger(n) || n < 1 || n > MAX_EXTENSION_DAYS) {
      throw new BadRequestError(`Days must be a whole number between 1 and ${MAX_EXTENSION_DAYS}`);
    }
    const colomboToday = new Date(now.getTime() + COLOMBO_OFFSET_MS);
    const target = new Date(Date.UTC(colomboToday.getUTCFullYear(), colomboToday.getUTCMonth(), colomboToday.getUTCDate() + n));
    return endOfColomboDay(target.getUTCFullYear(), target.getUTCMonth() + 1, target.getUTCDate());
  }

  if (dueDate === undefined || dueDate === null || dueDate === "") {
    throw new BadRequestError("A new due date (dueDate) or a number of days is required");
  }
  const text = String(dueDate).trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const date = dateOnly ? endOfColomboDay(dateOnly[1], dateOnly[2], dateOnly[3]) : new Date(text);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestError("Invalid due date. Use a date such as 2026-10-28");
  }
  return date;
}

function cleanExtensionNote(note) {
  if (note === undefined || note === null) return null;
  const text = String(note).trim();
  if (text === "") return null;
  if (text.length > MAX_NOTE_LENGTH) {
    throw new BadRequestError(`The note must be at most ${MAX_NOTE_LENGTH} characters`);
  }
  return text;
}

function formatExtendedInstallment(inst) {
  return {
    installmentId: inst.installmentId,
    installmentNo: inst.installmentNo,
    enrollmentId: inst.enrollmentId,
    courseName: inst.enrollment?.batch?.course?.courseName ?? null,
    amountDue: Number(inst.amountDue),
    status: inst.status,
    dueDate: inst.dueDate,
    originalDueDate: inst.originalDueDate ?? null,
    extendedAt: inst.extendedAt ?? null,
    extensionNote: inst.extensionNote ?? null,
  };
}

const round2 = (n) => Math.round(n * 100) / 100;
const toNumber = (v) => (v === null || v === undefined ? 0 : Number(v));

/**
 * A query-string value that must be a single string or number (not repeated)
 */
function ensureSingleString(val, paramName) {
  if (val === undefined || val === null) return undefined;
  if (Array.isArray(val)) {
    throw new BadRequestError(`Query parameter '${paramName}' must be a single value, not an array`);
  }
  if (typeof val !== "string" && typeof val !== "number") {
    throw new BadRequestError(`Query parameter '${paramName}' must be a string or a number`);
  }
  return String(val).trim();
}

/**
 * A query-string value that must be a positive integer; undefined when absent or blank
 */
function ensureInteger(val, paramName) {
  const strVal = ensureSingleString(val, paramName);
  if (strVal === undefined || strVal === "") return undefined;
  if (!/^\d+$/.test(strVal)) {
    throw new BadRequestError(`Query parameter '${paramName}' must be a valid positive integer`);
  }
  const parsed = parseInt(strVal, 10);
  if (parsed <= 0) {
    throw new BadRequestError(`Query parameter '${paramName}' must be a positive integer greater than zero`);
  }
  return parsed;
}

/**
 * An optional ISO date query value → Date (undefined when absent)
 */
function ensureDate(val, paramName) {
  const strVal = ensureSingleString(val, paramName);
  if (strVal === undefined || strVal === "") return undefined;
  const date = new Date(strVal);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestError(`Invalid ${paramName} format. Use an ISO 8601 format (e.g. YYYY-MM-DD)`);
  }
  return date;
}

/** Overdue = flagged OVERDUE, or still UNPAID after its due date */
function isOverdueInstallment(installment, now) {
  return (
    installment.status === "OVERDUE" ||
    (installment.status === "UNPAID" && new Date(installment.dueDate) < now)
  );
}

/** A route-parameter id that must be a positive integer */
function parseId(val, label) {
  const str = String(val ?? "").trim();
  if (!/^\d+$/.test(str) || parseInt(str, 10) <= 0) {
    throw new BadRequestError(`Invalid ${label}. ID must be a positive integer`);
  }
  return parseInt(str, 10);
}

function generateOnlineTransactionRef() {
  return `ONL-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

class PaymentService {
  async createPayment(paymentData) {
    if (!paymentData) {
      throw new BadRequestError("Request body is missing or empty");
    }
    const { enrollmentId, amount, paymentMethod, transactionRef, installmentIds, status, paidAt } = paymentData;

    // 1. Basic validation
    if (!enrollmentId) {
      throw new BadRequestError("Enrollment ID is required");
    }
    if (amount === undefined || amount === null) {
      throw new BadRequestError("Payment amount is required");
    }
    const parsedAmount = parseFloat(amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      throw new BadRequestError("Payment amount must be a positive number");
    }
    if (!paymentMethod) {
      throw new BadRequestError("Payment method is required");
    }
    if (!transactionRef) {
      throw new BadRequestError("Transaction reference is required");
    }

    // 2. Validate enrollment existence
    const enrollment = await paymentRepository.findEnrollmentById(enrollmentId);
    if (!enrollment) {
      throw new NotFoundError(`Enrollment with ID ${enrollmentId} not found`);
    }

    // An offer that ended before the student paid moves them to the main price first,
    // so the installments allocated below carry the right amounts
    await coursePriceService.expireOfferIfUnpaid(enrollment.enrollmentId);

    // 3. Verify transactionRef uniqueness
    const existingPayment = await paymentRepository.findPaymentByTransactionRef(transactionRef);
    if (existingPayment) {
      throw new ConflictError(`Payment with transaction reference '${transactionRef}' already exists`);
    }

    let installmentIdsToPay = [];
    let excessAmount = parsedAmount;

    // 4. Handle installment matching
    if (installmentIds !== undefined && installmentIds !== null) {
      if (!Array.isArray(installmentIds)) {
        throw new BadRequestError("installmentIds must be an array of numbers");
      }
      
      if (installmentIds.length > 0) {
        // Fetch specified installments
        const installments = await paymentRepository.findInstallmentsByIds(installmentIds, enrollmentId);
        
        // Check if all specified installments exist and belong to this enrollment
        if (installments.length !== installmentIds.length) {
          throw new BadRequestError("One or more specified installments do not exist or do not belong to this enrollment");
        }

        // Verify installments are unpaid/overdue
        const alreadyPaid = installments.filter(inst => inst.status === "PAID");
        if (alreadyPaid.length > 0) {
          const ids = alreadyPaid.map(i => i.installmentId).join(", ");
          throw new BadRequestError(`Installment(s) [${ids}] have already been paid`);
        }

        installmentIdsToPay = installmentIds.map(id => parseInt(id, 10));
        
        // Calculate total amount due for these installments
        const totalDue = installments.reduce((sum, inst) => sum + parseFloat(inst.amountDue), 0);
        excessAmount = parsedAmount - totalDue;
      }
    } else {
      // Auto-allocation logic: fetch unpaid/overdue installments sorted by installmentNo
      const unpaidInstallments = await paymentRepository.findUnpaidInstallmentsByEnrollment(enrollmentId);
      
      let remaining = parsedAmount;
      for (const inst of unpaidInstallments) {
        const due = parseFloat(inst.amountDue);
        if (remaining >= due) {
          installmentIdsToPay.push(inst.installmentId);
          remaining -= due;
        } else {
          // Break loop as remaining is not enough to cover the next installment
          break;
        }
      }
      excessAmount = remaining;
    }

    // Resolve discount if full payment (single installment)
    const totalInstallmentCount = await paymentRepository.countInstallmentsByEnrollment(enrollmentId);
    let discountOfferId = null;
    let discountAmount = null;

    if (totalInstallmentCount === 1) {
      const installments = await paymentRepository.findInstallmentsByEnrollment(enrollmentId);
      if (installments && installments.length > 0) {
        const installment = installments[0];
        const plan = await paymentRepository.findPaymentPlanById(installment.planId);
        if (plan) {
          const discountService = require("./discount.service");
          const discountResult = await discountService.resolveDiscountsForPayment({
            courseId: enrollment.batch.courseId,
            numInstallments: plan.numInstallments,
            registeredAt: enrollment.enrolledAt,
            paymentAmount: parseFloat(plan.totalAmount),
          });

          if (discountResult) {
            discountOfferId = discountResult.discountOffer.id;
            discountAmount = discountResult.discountAmount;
          }
        }
      }
    }

    // 5. Create payment and update installments
    const { payment, updatedInstallments } = await paymentRepository.createPaymentWithInstallments(
      {
        enrollmentId,
        amount: parsedAmount,
        paymentMethod,
        transactionRef,
        status,
        paidAt,
        discountOfferId,
        discountAmount,
      },
      installmentIdsToPay
    );

    // 6. Return response data
    return {
      payment: {
        paymentId: payment.paymentId,
        enrollmentId: payment.enrollmentId,
        amount: parseFloat(payment.amount),
        paymentMethod: payment.paymentMethod,
        transactionRef: payment.transactionRef,
        status: payment.status,
        paidAt: payment.paidAt,
        discountOfferId: payment.discountOfferId || null,
        discountAmount: payment.discountAmount ? parseFloat(payment.discountAmount) : null,
      },
      paidInstallments: updatedInstallments.map(inst => ({
        installmentId: inst.installmentId,
        installmentNo: inst.installmentNo,
        amountDue: parseFloat(inst.amountDue),
        dueDate: inst.dueDate,
        status: inst.status,
      })),
      excessAmount: parseFloat(excessAmount.toFixed(2)),
      enrollment: {
        enrollmentId: enrollment.enrollmentId,
        studentId: enrollment.studentId,
        studentName: enrollment.student?.user?.fullName || null,
        studentEmail: enrollment.student?.user?.email || null,
        batchName: enrollment.batch?.batchName || null,
        courseName: enrollment.batch?.course?.courseName || null,
      }
    };
  }

  async getPaymentById(paymentId) {
    const idStr = String(paymentId).trim();
    if (!/^\d+$/.test(idStr)) {
      throw new BadRequestError("Invalid payment ID format. ID must be a positive integer");
    }

    const parsedId = parseInt(idStr, 10);
    if (parsedId <= 0) {
      throw new BadRequestError("Payment ID must be greater than zero");
    }

    const payment = await paymentRepository.findPaymentById(parsedId);
    if (!payment) {
      throw new NotFoundError(`Payment with ID ${paymentId} not found`);
    }

    return {
      paymentId: payment.paymentId,
      enrollmentId: payment.enrollmentId,
      amount: parseFloat(payment.amount),
      paymentMethod: payment.paymentMethod,
      transactionRef: payment.transactionRef,
      status: payment.status,
      paidAt: payment.paidAt,
      discountOfferId: payment.discountOfferId || null,
      discountAmount: payment.discountAmount ? parseFloat(payment.discountAmount) : null,
      enrollment: {
        enrollmentId: payment.enrollment.enrollmentId,
        studentId: payment.enrollment.studentId,
        studentName: payment.enrollment.student?.user?.fullName || null,
        studentEmail: payment.enrollment.student?.user?.email || null,
        studentCode: payment.enrollment.student?.studentCode || null,
        batchName: payment.enrollment.batch?.batchName || null,
        courseName: payment.enrollment.batch?.course?.courseName || null,
      },
      paymentInstallments: payment.paymentInstallments.map(inst => ({
        installmentId: inst.installmentId,
        installmentNo: inst.installmentNo,
        amountDue: parseFloat(inst.amountDue),
        dueDate: inst.dueDate,
        status: inst.status,
      })),
    };
  }

  async getPayments(filters) {
    // Extract and validate pagination
    const pageVal = ensureInteger(filters.page, "page") ?? 1;
    const limitVal = ensureInteger(filters.limit, "limit") ?? 10;

    const skip = (pageVal - 1) * limitVal;
    const take = limitVal;

    // Extract and validate sorting
    const sortByVal = ensureSingleString(filters.sortBy, "sortBy") ?? "paidAt";
    const sortOrderVal = ensureSingleString(filters.sortOrder, "sortOrder") ?? "desc";

    const allowedSortFields = ["paidAt", "amount", "paymentId"];
    if (!allowedSortFields.includes(sortByVal)) {
      throw new BadRequestError(`Invalid sortBy field. Allowed: ${allowedSortFields.join(", ")}`);
    }

    const order = sortOrderVal.toLowerCase();
    if (order !== "asc" && order !== "desc") {
      throw new BadRequestError("sortOrder query parameter must be either 'asc' or 'desc'");
    }
    const orderBy = { [sortByVal]: order };

    // Build the query filter
    const where = {};

    const enrollmentIdVal = ensureInteger(filters.enrollmentId, "enrollmentId");
    if (enrollmentIdVal) {
      where.enrollmentId = enrollmentIdVal;
    }

    const statusVal = ensureSingleString(filters.status, "status");
    if (statusVal) {
      const upperStatus = statusVal.toUpperCase();
      if (!["PENDING", "SUCCESS", "FAILED"].includes(upperStatus)) {
        throw new BadRequestError("Invalid status. Allowed: PENDING, SUCCESS, FAILED");
      }
      where.status = upperStatus;
    }

    const paymentMethodVal = ensureSingleString(filters.paymentMethod, "paymentMethod");
    if (paymentMethodVal) {
      where.paymentMethod = {
        contains: paymentMethodVal,
        mode: "insensitive",
      };
    }

    const transactionRefVal = ensureSingleString(filters.transactionRef, "transactionRef");
    if (transactionRefVal) {
      where.transactionRef = {
        contains: transactionRefVal,
        mode: "insensitive",
      };
    }

    const startDateVal = ensureSingleString(filters.startDate, "startDate");
    const endDateVal = ensureSingleString(filters.endDate, "endDate");
    if (startDateVal || endDateVal) {
      where.paidAt = {};
      if (startDateVal) {
        const start = new Date(startDateVal);
        if (isNaN(start.getTime())) {
          throw new BadRequestError("Invalid startDate format. Use an ISO 8601 format (e.g. YYYY-MM-DD)");
        }
        where.paidAt.gte = start;
      }
      if (endDateVal) {
        const end = new Date(endDateVal);
        if (isNaN(end.getTime())) {
          throw new BadRequestError("Invalid endDate format. Use an ISO 8601 format (e.g. YYYY-MM-DD)");
        }
        where.paidAt.lte = end;
      }
    }

    const enrollmentFilter = {};
    const studentIdVal = ensureInteger(filters.studentId, "studentId");
    if (studentIdVal) {
      enrollmentFilter.studentId = studentIdVal;
    }

    const studentCodeVal = ensureSingleString(filters.studentCode, "studentCode");
    if (studentCodeVal) {
      enrollmentFilter.student = {
        studentCode: {
          contains: studentCodeVal,
          mode: "insensitive",
        },
      };
    }

    const batchIdVal = ensureInteger(filters.batchId, "batchId");
    if (batchIdVal) {
      enrollmentFilter.batchId = batchIdVal;
    }

    const courseIdVal = ensureInteger(filters.courseId, "courseId");
    if (courseIdVal) {
      enrollmentFilter.batch = enrollmentFilter.batch || {};
      enrollmentFilter.batch.courseId = courseIdVal;
    }

    if (Object.keys(enrollmentFilter).length > 0) {
      where.enrollment = enrollmentFilter;
    }

    const { payments, total } = await paymentRepository.findAndCountPayments({
      where,
      skip,
      take,
      orderBy,
    });

    const formattedPayments = payments.map(payment => ({
      paymentId: payment.paymentId,
      enrollmentId: payment.enrollmentId,
      amount: parseFloat(payment.amount),
      paymentMethod: payment.paymentMethod,
      transactionRef: payment.transactionRef,
      status: payment.status,
      paidAt: payment.paidAt,
      discountOfferId: payment.discountOfferId || null,
      discountAmount: payment.discountAmount ? parseFloat(payment.discountAmount) : null,
      enrollment: {
        enrollmentId: payment.enrollment.enrollmentId,
        studentId: payment.enrollment.studentId,
        studentName: payment.enrollment.student?.user?.fullName || null,
        studentEmail: payment.enrollment.student?.user?.email || null,
        studentCode: payment.enrollment.student?.studentCode || null,
        batchId: payment.enrollment.batchId ?? null,
        batchName: payment.enrollment.batch?.batchName || null,
        courseId: payment.enrollment.batch?.courseId ?? null,
        courseName: payment.enrollment.batch?.course?.courseName || null,
      },
    }));

    return {
      payments: formattedPayments,
      pagination: {
        total,
        page: pageVal,
        limit: limitVal,
        totalPages: Math.ceil(total / limitVal),
      },
    };
  }

  async setupInstallmentPlan(enrollmentId, planId, startDate) {
    if (enrollmentId === undefined || enrollmentId === null) {
      throw new BadRequestError("Enrollment ID is required");
    }
    if (planId === undefined || planId === null) {
      throw new BadRequestError("Plan ID is required");
    }

    const enrollmentIdStr = String(enrollmentId).trim();
    if (!/^\d+$/.test(enrollmentIdStr)) {
      throw new BadRequestError("Invalid enrollment ID format. ID must be a positive integer");
    }
    const parsedEnrollmentId = parseInt(enrollmentIdStr, 10);
    if (parsedEnrollmentId <= 0) {
      throw new BadRequestError("Enrollment ID must be greater than zero");
    }

    const planIdStr = String(planId).trim();
    if (!/^\d+$/.test(planIdStr)) {
      throw new BadRequestError("Plan ID must be a positive integer");
    }
    const parsedPlanId = parseInt(planIdStr, 10);
    if (parsedPlanId <= 0) {
      throw new BadRequestError("Plan ID must be greater than zero");
    }

    let parsedStartDate = new Date();
    if (startDate !== undefined && startDate !== null) {
      parsedStartDate = new Date(startDate);
      if (isNaN(parsedStartDate.getTime())) {
        throw new BadRequestError("Invalid startDate format. Use ISO 8601 format (e.g., YYYY-MM-DD)");
      }
    }

    // Verify enrollment existence
    const enrollment = await paymentRepository.findEnrollmentById(parsedEnrollmentId);
    if (!enrollment) {
      throw new NotFoundError(`Enrollment with ID ${parsedEnrollmentId} not found`);
    }

    // Verify plan existence
    const plan = await paymentRepository.findPaymentPlanById(parsedPlanId);
    if (!plan) {
      throw new NotFoundError(`Payment Plan with ID ${parsedPlanId} not found`);
    }

    if (plan.status !== "ACTIVE") {
      throw new BadRequestError("Cannot set up installment plan with an INACTIVE payment plan");
    }

    // Verify course matching
    const enrollmentCourseId = enrollment.batch?.courseId;
    if (plan.courseId !== enrollmentCourseId) {
      throw new BadRequestError(`Payment Plan with ID ${parsedPlanId} belongs to Course ID ${plan.courseId}, but the student is enrolled in Course ID ${enrollmentCourseId}`);
    }

    // Verify no existing installments
    const existingCount = await paymentRepository.countInstallmentsByEnrollment(parsedEnrollmentId);
    if (existingCount > 0) {
      throw new ConflictError(`An installment schedule has already been set up for Enrollment ID ${parsedEnrollmentId}`);
    }

    // Resolve discount
    const discountService = require("./discount.service");
    const discountResult = await discountService.resolveDiscountsForPayment({
      courseId: enrollmentCourseId,
      numInstallments: plan.numInstallments,
      registeredAt: enrollment.enrolledAt,
      paymentAmount: parseFloat(plan.totalAmount),
    });

    let discountAmount = 0;
    if (discountResult) {
      discountAmount = discountResult.discountAmount;
    }

    // Generate installments
    const totalAmount = parseFloat(plan.totalAmount) - discountAmount;
    const numInstallments = plan.numInstallments;
    const installmentsData = [];

    const baseAmount = parseFloat((totalAmount / numInstallments).toFixed(2));
    let accumulated = 0;

    for (let i = 1; i <= numInstallments; i++) {
      let amountDue;
      if (i === numInstallments) {
        amountDue = parseFloat((totalAmount - accumulated).toFixed(2));
      } else {
        amountDue = baseAmount;
        accumulated += baseAmount;
      }

      const dueDate = new Date(parsedStartDate);
      dueDate.setMonth(parsedStartDate.getMonth() + (i - 1));

      installmentsData.push({
        enrollmentId: parsedEnrollmentId,
        planId: parsedPlanId,
        installmentNo: i,
        dueDate,
        amountDue,
        status: "UNPAID",
      });
    }

    await paymentRepository.createInstallments(installmentsData);

    const generated = await paymentRepository.findInstallmentsByEnrollment(parsedEnrollmentId);

    return generated.map(inst => ({
      installmentId: inst.installmentId,
      enrollmentId: inst.enrollmentId,
      planId: inst.planId,
      installmentNo: inst.installmentNo,
      dueDate: inst.dueDate,
      amountDue: parseFloat(inst.amountDue),
      status: inst.status,
    }));
  }

  /**
   * Payment methods for filters and forms: the standard list plus anything
   * already recorded on a payment (merged case-insensitively).
   * @returns {Promise<Array<{ value: string, label: string, count: number, isStandard: boolean }>>}
   */
  async getPaymentMethods() {
    const groups = await paymentRepository.findPaymentMethodGroups();
    const merged = new Map();

    for (const label of STANDARD_PAYMENT_METHODS) {
      merged.set(label.toLowerCase(), { value: label, label, count: 0, isStandard: true });
    }

    for (const group of groups) {
      const raw = (group.paymentMethod || "").trim();
      if (!raw) continue;
      const count = group._count?._all ?? 0;
      const existing = merged.get(raw.toLowerCase());
      if (existing) {
        existing.count += count;
      } else {
        merged.set(raw.toLowerCase(), { value: raw, label: raw, count, isStandard: false });
      }
    }

    return Array.from(merged.values()).sort((a, b) => a.label.localeCompare(b.label));
  }

  /**
   * Collected money plus upcoming and overdue installment totals as of now,
   * optionally limited to one course and/or batch.
   */
  async getPaymentSummary(filters = {}) {
    const courseId = ensureInteger(filters.courseId, "courseId");
    const batchId = ensureInteger(filters.batchId, "batchId");
    const now = new Date();

    const { overdue, upcoming, collected } = await paymentRepository.getFinancialSnapshot({
      courseId,
      batchId,
      now,
    });

    return {
      scope: { courseId: courseId ?? null, batchId: batchId ?? null },
      asOf: now.toISOString(),
      collected: { amount: round2(toNumber(collected._sum.amount)), count: collected._count._all },
      upcoming: { amount: round2(toNumber(upcoming._sum.amountDue)), count: upcoming._count._all },
      overdue: { amount: round2(toNumber(overdue._sum.amountDue)), count: overdue._count._all },
    };
  }

  /**
   * One financial row per batch: enrolled students, money collected (optionally
   * within a paid-at window) and the upcoming / overdue installments as of now.
   */
  async getBatchSummary(filters = {}) {
    const courseId = ensureInteger(filters.courseId, "courseId");
    const startDate = ensureDate(filters.startDate, "startDate");
    const endDate = ensureDate(filters.endDate, "endDate");
    const now = new Date();

    const batches = await paymentRepository.findBatchFinancialRows({ courseId, startDate, endDate });

    const rows = batches.map((batch) => {
      const row = {
        batchId: batch.batchId,
        batchName: batch.batchName,
        batchType: batch.batchType,
        batchStatus: batch.status,
        courseId: batch.courseId,
        courseName: batch.course?.courseName || null,
        enrolledStudents: batch.enrollments.length,
        collectedAmount: 0,
        successfulPayments: 0,
        pendingPayments: 0,
        failedPayments: 0,
        discountAmount: 0,
        upcomingAmount: 0,
        upcomingCount: 0,
        overdueAmount: 0,
        overdueCount: 0,
        studentsOverdue: 0,
      };

      for (const enrollment of batch.enrollments) {
        for (const payment of enrollment.payments) {
          if (payment.status === "SUCCESS") {
            row.collectedAmount += toNumber(payment.amount);
            row.discountAmount += toNumber(payment.discountAmount);
            row.successfulPayments += 1;
          } else if (payment.status === "PENDING") {
            row.pendingPayments += 1;
          } else if (payment.status === "FAILED") {
            row.failedPayments += 1;
          }
        }

        let hasOverdue = false;
        for (const installment of enrollment.paymentInstallments) {
          if (installment.status === "PAID") continue;
          if (isOverdueInstallment(installment, now)) {
            row.overdueAmount += toNumber(installment.amountDue);
            row.overdueCount += 1;
            hasOverdue = true;
          } else {
            row.upcomingAmount += toNumber(installment.amountDue);
            row.upcomingCount += 1;
          }
        }
        if (hasOverdue) row.studentsOverdue += 1;
      }

      row.collectedAmount = round2(row.collectedAmount);
      row.discountAmount = round2(row.discountAmount);
      row.upcomingAmount = round2(row.upcomingAmount);
      row.overdueAmount = round2(row.overdueAmount);
      return row;
    });

    return {
      batches: rows,
      meta: {
        asOf: now.toISOString(),
        courseId: courseId ?? null,
        startDate: startDate ? startDate.toISOString() : null,
        endDate: endDate ? endDate.toISOString() : null,
      },
    };
  }

  /**
   * Overdue installments across all students — flagged OVERDUE, or still UNPAID
   * past their due date — for the admin "who owes what" view. One row per
   * installment, so a student with several overdue installments appears once per row.
   */
  async getOverdueInstallments(filters = {}) {
    const pageVal = ensureInteger(filters.page, "page") ?? 1;
    const limitVal = ensureInteger(filters.limit, "limit") ?? 20;
    const skip = (pageVal - 1) * limitVal;
    const take = limitVal;

    const sortByVal = ensureSingleString(filters.sortBy, "sortBy") ?? "dueDate";
    const sortOrderVal = ensureSingleString(filters.sortOrder, "sortOrder") ?? "asc";
    const allowedSortFields = ["dueDate", "amountDue"];
    if (!allowedSortFields.includes(sortByVal)) {
      throw new BadRequestError(`Invalid sortBy field. Allowed: ${allowedSortFields.join(", ")}`);
    }
    const order = sortOrderVal.toLowerCase();
    if (order !== "asc" && order !== "desc") {
      throw new BadRequestError("sortOrder query parameter must be either 'asc' or 'desc'");
    }

    const now = new Date();
    const enrollmentFilter = {};

    const batchIdVal = ensureInteger(filters.batchId, "batchId");
    if (batchIdVal) enrollmentFilter.batchId = batchIdVal;

    const courseIdVal = ensureInteger(filters.courseId, "courseId");
    if (courseIdVal) enrollmentFilter.batch = { courseId: courseIdVal };

    const searchVal = ensureSingleString(filters.search, "search");
    if (searchVal) {
      enrollmentFilter.student = {
        OR: [
          { studentCode: { contains: searchVal, mode: "insensitive" } },
          { user: { fullName: { contains: searchVal, mode: "insensitive" } } },
        ],
      };
    }

    const where = {
      OR: [{ status: "OVERDUE" }, { status: "UNPAID", dueDate: { lt: now } }],
      ...(Object.keys(enrollmentFilter).length > 0 ? { enrollment: enrollmentFilter } : {}),
    };

    const [{ installments, total }, totals] = await Promise.all([
      paymentRepository.findAndCountOverdueInstallments({
        where,
        skip,
        take,
        orderBy: { [sortByVal]: order },
      }),
      paymentRepository.getOverdueTotals(where),
    ]);

    const dayMs = 24 * 60 * 60 * 1000;
    const formatted = installments.map((inst) => ({
      installmentId: inst.installmentId,
      installmentNo: inst.installmentNo,
      amountDue: parseFloat(inst.amountDue),
      dueDate: inst.dueDate,
      status: inst.status,
      daysOverdue: Math.max(0, Math.floor((now.getTime() - new Date(inst.dueDate).getTime()) / dayMs)),
      enrollmentId: inst.enrollment.enrollmentId,
      studentId: inst.enrollment.studentId,
      studentName: inst.enrollment.student?.user?.fullName || null,
      studentCode: inst.enrollment.student?.studentCode || null,
      studentEmail: inst.enrollment.student?.user?.email || null,
      studentPhone: inst.enrollment.student?.user?.phone || null,
      batchId: inst.enrollment.batch?.batchId ?? null,
      batchName: inst.enrollment.batch?.batchName || null,
      courseId: inst.enrollment.batch?.course?.courseId ?? null,
      courseName: inst.enrollment.batch?.course?.courseName || null,
    }));

    return {
      installments: formatted,
      summary: {
        asOf: now.toISOString(),
        totalOverdueAmount: round2(totals.totalAmount),
        totalOverdueInstallments: totals.totalInstallments,
        studentsAffected: totals.studentsAffected,
      },
      pagination: {
        total,
        page: pageVal,
        limit: limitVal,
        totalPages: Math.ceil(total / limitVal),
      },
    };
  }

  /**
   * Begin paying one installment on behalf of a student.
   *
   * The amount always comes from the installment, never from the request. A
   * PENDING payment is attached to the installment first; the installment only
   * becomes PAID when the gateway reports success (settlePayment). With no
   * gateway configured nothing is written and a 501 is returned.
   *
   * @param {{ studentId: string|number, installmentId: string|number, requestingUser: object }} input
   * @returns {Promise<{ message: string, data: object }>}
   */
  async initiateInstallmentPayment({ studentId, installmentId, requestingUser }) {
    const targetStudentId = parseId(studentId, "student ID");
    const targetInstallmentId = parseId(installmentId, "installment ID");

    // Route middleware already enforces this; kept here so the service is safe on its own
    if (
      !requestingUser ||
      requestingUser.role !== "STUDENT" ||
      requestingUser.studentId !== targetStudentId
    ) {
      throw new AppError("Access denied: you can only pay your own installments", 403);
    }

    let installment = await paymentRepository.findInstallmentForPayment(targetInstallmentId);
    // A missing installment and someone else's installment look identical on purpose
    if (!installment || installment.enrollment.studentId !== targetStudentId) {
      throw new NotFoundError("Installment not found");
    }
    if (installment.status === "PAID") {
      throw new ConflictError("This installment has already been paid");
    }

    const gateway = getGateway();
    if (!gateway) {
      throw new NotImplementedError(
        "Online payment is not enabled yet. Please contact the administration to settle this installment."
      );
    }

    // Deal with a payment that is already attached to this installment
    const attached = installment.payment;
    if (attached) {
      if (attached.status === "SUCCESS") {
        throw new ConflictError("This installment has already been paid");
      }
      if (attached.status === "PENDING") {
        // A pending bank slip waits for an admin, however long that takes
        if (attached.paymentMethod !== ONLINE_PAYMENT_METHOD) {
          throw new ConflictError("A bank slip for this installment is already awaiting approval.");
        }
        const ageMs = Date.now() - new Date(attached.paidAt).getTime();
        if (ageMs < PENDING_PAYMENT_TTL_MS) {
          throw new ConflictError(
            "A payment for this installment is already in progress. Please wait a few minutes and try again."
          );
        }
        // Abandoned checkout: close it so the installment can be paid again
        await paymentRepository.settlePendingPayment(attached.paymentId, "FAILED");
      }
      await paymentRepository.releaseInstallment(targetInstallmentId);
    }

    // The offer ended before the student started paying: installments move to the main price.
    // Runs after abandoned attempts are closed, so an abandoned one cannot hold the offer price.
    if (await coursePriceService.expireOfferIfUnpaid(installment.enrollmentId)) {
      installment = await paymentRepository.findInstallmentForPayment(targetInstallmentId);
    }

    const amount = round2(toNumber(installment.amountDue));
    if (!(amount > 0)) {
      throw new BadRequestError("This installment has no amount to pay");
    }

    const payment = await paymentRepository.createPendingInstallmentPayment({
      enrollmentId: installment.enrollmentId,
      installmentId: targetInstallmentId,
      amount,
      paymentMethod: ONLINE_PAYMENT_METHOD,
      transactionRef: generateOnlineTransactionRef(),
    });

    const courseName = installment.enrollment.batch?.course?.courseName || "Course";
    return this.runCheckout({
      gateway,
      payment,
      studentId: targetStudentId,
      description: `${courseName} - installment ${installment.installmentNo}`,
      context: { installment: { installmentId: targetInstallmentId, installmentNo: installment.installmentNo } },
      extraData: { installmentId: targetInstallmentId },
    });
  }

  /**
   * Begin paying the remaining course fee for an enrollment that has NO
   * installment plan. (With a plan, students pay installment by installment.)
   *
   * The balance is worked out here: course fee minus successful payments.
   * Nothing is written when no gateway is configured.
   *
   * @param {{ studentId: string|number, enrollmentId: string|number, requestingUser: object }} input
   * @returns {Promise<{ message: string, data: object }>}
   */
  async initiateEnrollmentPayment({ studentId, enrollmentId, requestingUser }) {
    const targetStudentId = parseId(studentId, "student ID");
    const targetEnrollmentId = parseId(enrollmentId, "enrollment ID");

    if (
      !requestingUser ||
      requestingUser.role !== "STUDENT" ||
      requestingUser.studentId !== targetStudentId
    ) {
      throw new AppError("Access denied: you can only pay for your own courses", 403);
    }

    let enrollment = await paymentRepository.findEnrollmentForPayment(targetEnrollmentId);
    // A missing enrollment and someone else's enrollment look identical on purpose
    if (!enrollment || enrollment.studentId !== targetStudentId) {
      throw new NotFoundError("Enrollment not found");
    }
    if (enrollment.paymentInstallments.length > 0) {
      throw new ConflictError("This course has an installment plan. Please pay it one installment at a time.");
    }

    // The offer ended before the student started paying: the main price applies from now on
    if (await coursePriceService.expireOfferIfUnpaid(targetEnrollmentId)) {
      enrollment = await paymentRepository.findEnrollmentForPayment(targetEnrollmentId);
    }

    // The student's agreed price (offer or main price for their team); Course.price for older enrollments
    const price = round2(coursePriceService.priceDue(enrollment).amount);
    if (!(price > 0)) {
      throw new BadRequestError("This course has no fee to pay");
    }
    const paid = round2(
      enrollment.payments.filter((p) => p.status === "SUCCESS").reduce((sum, p) => sum + toNumber(p.amount), 0)
    );
    const balance = round2(price - paid);
    if (!(balance > 0)) {
      throw new ConflictError("This course has already been paid in full");
    }

    const gateway = getGateway();
    if (!gateway) {
      throw new NotImplementedError(
        "Online payment is not enabled yet. Please contact the administration to settle your course fee."
      );
    }

    // Close abandoned attempts; a recent one blocks a second attempt
    const pendingSince = new Date(Date.now() - PENDING_PAYMENT_TTL_MS);
    for (const attempt of enrollment.payments) {
      if (attempt.status !== "PENDING") continue;
      // A pending bank slip waits for an admin, however long that takes
      if (attempt.paymentMethod !== ONLINE_PAYMENT_METHOD) {
        throw new ConflictError("A bank slip for this course is already awaiting approval.");
      }
      if (new Date(attempt.paidAt) >= pendingSince) {
        throw new ConflictError(
          "A payment for this course is already in progress. Please wait a few minutes and try again."
        );
      }
      await paymentRepository.settlePendingPayment(attempt.paymentId, "FAILED");
    }

    const payment = await paymentRepository.createPendingEnrollmentPayment({
      enrollmentId: targetEnrollmentId,
      amount: balance,
      paymentMethod: ONLINE_PAYMENT_METHOD,
      transactionRef: generateOnlineTransactionRef(),
      pendingSince,
    });

    const courseName = enrollment.batch?.course?.courseName || "Course";
    return this.runCheckout({
      gateway,
      payment,
      studentId: targetStudentId,
      description: `${courseName} - course fee balance`,
      context: { enrollment: { enrollmentId: targetEnrollmentId } },
      extraData: { enrollmentId: targetEnrollmentId },
    });
  }

  /**
   * Shared tail of every online payment: ask the gateway, then either hand
   * back its hosted checkout page (payment stays PENDING) or settle at once.
   * A gateway failure or an unusable answer closes the payment as FAILED so the
   * student can try again.
   * @private
   */
  async runCheckout({ gateway, payment, studentId, description, context, extraData }) {
    let checkout;
    try {
      checkout = await gateway.createCheckout({
        payment: {
          paymentId: payment.paymentId,
          transactionRef: payment.transactionRef,
          amount: Number(payment.amount),
        },
        student: { studentId },
        description,
        ...context,
      });
    } catch (error) {
      console.error(`[PaymentGateway:${gateway.name}] createCheckout failed:`, error.message);
      await paymentRepository.settlePendingPayment(payment.paymentId, "FAILED");
      throw new BadGatewayError("The payment provider could not be reached. Please try again shortly.");
    }

    const base = {
      paymentId: payment.paymentId,
      transactionRef: payment.transactionRef,
      amount: Number(payment.amount),
      ...extraData,
    };

    if (checkout && checkout.checkoutUrl) {
      return {
        message: "Continue to the payment page to complete your payment.",
        data: { ...base, status: "PENDING", completed: false, checkoutUrl: checkout.checkoutUrl },
      };
    }

    if (checkout && (checkout.settled === "SUCCESS" || checkout.settled === "FAILED")) {
      const settled = await this.settlePayment(payment.paymentId, checkout.settled);
      if (settled.status === "SUCCESS") {
        return {
          message:
            gateway.name === "sandbox"
              ? "Payment received (sandbox test mode)."
              : "Payment received. Thank you!",
          data: { ...base, status: "SUCCESS", completed: true },
        };
      }
      throw new BadRequestError("The payment was declined. Please try again.");
    }

    await paymentRepository.settlePendingPayment(payment.paymentId, "FAILED");
    throw new BadGatewayError("The payment provider returned an unexpected response.");
  }

  /**
   * Give one unpaid installment a later deadline (an admin agreeing an extension with
   * the student). Unlocks the student if this was what locked them, and they lock
   * again by themselves if the new date passes unpaid.
   * @param {number|string} installmentIdParam
   * @param {{dueDate?: string, days?: number, note?: string}} body
   * @param {number} adminUserId
   */
  async extendInstallment(installmentIdParam, body = {}, adminUserId) {
    const idText = String(installmentIdParam).trim();
    if (!/^\d+$/.test(idText) || parseInt(idText, 10) <= 0) {
      throw new BadRequestError("Installment ID must be a positive integer");
    }
    const installmentId = parseInt(idText, 10);
    const now = new Date();

    const installment = await paymentRepository.findInstallmentForExtension(installmentId);
    if (!installment) throw new NotFoundError(`Installment with ID ${installmentId} not found`);
    if (installment.status === "PAID") {
      throw new ConflictError("This installment is already paid, so there is nothing to extend");
    }

    const dueDate = resolveExtensionDate(body, now);
    if (dueDate.getTime() <= now.getTime()) {
      throw new BadRequestError("The new due date must be in the future");
    }
    if (dueDate.getTime() <= new Date(installment.dueDate).getTime()) {
      throw new BadRequestError("The new due date must be later than the current due date");
    }
    const note = cleanExtensionNote(body.note);

    await paymentRepository.extendInstallments([installment], { dueDate, note, adminUserId, now });
    const updated = await paymentRepository.findInstallmentForExtension(installmentId);
    return formatExtendedInstallment(updated);
  }

  /**
   * Reopen the LMS for a student locked by overdue payments: every unpaid installment
   * that is past due gets the same new deadline.
   * @param {number|string} studentIdParam
   * @param {{dueDate?: string, days?: number, note?: string}} body
   * @param {number} adminUserId
   */
  async extendStudentOverdue(studentIdParam, body = {}, adminUserId) {
    const idText = String(studentIdParam).trim();
    if (!/^\d+$/.test(idText) || parseInt(idText, 10) <= 0) {
      throw new BadRequestError("Student ID must be a positive integer");
    }
    const studentId = parseInt(idText, 10);
    const now = new Date();

    const dueDate = resolveExtensionDate(body, now);
    if (dueDate.getTime() <= now.getTime()) {
      throw new BadRequestError("The new due date must be in the future");
    }
    const note = cleanExtensionNote(body.note);

    const overdue = await paymentRepository.findOverdueInstallmentsForStudent(studentId, now);
    if (overdue.length === 0) {
      throw new ConflictError("This student has no overdue installments to extend");
    }

    await paymentRepository.extendInstallments(overdue, { dueDate, note, adminUserId, now });
    return {
      studentId,
      dueDate,
      extendedCount: overdue.length,
      installments: overdue.map((i) => ({
        installmentId: i.installmentId,
        installmentNo: i.installmentNo,
        courseName: i.enrollment?.batch?.course?.courseName ?? null,
        amountDue: Number(i.amountDue),
        previousDueDate: i.dueDate,
      })),
    };
  }

  /**
   * Record the final outcome of a PENDING online payment. Safe to call twice.
   * This is the entry point a gateway webhook should use after verifying the
   * provider's signature.
   * @param {number} paymentId
   * @param {"SUCCESS"|"FAILED"} outcome
   */
  async settlePayment(paymentId, outcome) {
    if (outcome !== "SUCCESS" && outcome !== "FAILED") {
      throw new BadRequestError("Outcome must be SUCCESS or FAILED");
    }
    const payment = await paymentRepository.settlePendingPayment(paymentId, outcome);
    if (!payment) {
      throw new NotFoundError(`Payment with ID ${paymentId} not found`);
    }
    return payment;
  }
}

module.exports = new PaymentService();
