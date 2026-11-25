/**
 * Bank-transfer slips.
 *
 * A student uploads a photo / PDF of their bank slip for an installment (or for
 * the remaining fee of a course with no installment plan). That creates a
 * PENDING payment carrying the slip. Nothing counts as paid until an admin
 * approves it (payment -> SUCCESS, installment -> PAID) or rejects it with a
 * reason (payment -> FAILED, installment released so it can be paid again).
 */
const path = require("path");
const crypto = require("crypto");
const paymentRepository = require("../repositories/payment.repository");
const slipRepository = require("../repositories/paymentSlip.repository");
const slipStorage = require("./slipStorage.service");
const coursePriceService = require("./coursePrice.service");
const { detectSlipFileType } = require("../utils/fileSignature");
const {
  ONLINE_PAYMENT_METHOD,
  BANK_TRANSFER_METHOD,
  PENDING_PAYMENT_TTL_MS,
  maxSlipBytes,
} = require("../config/paymentConstants");
const {
  AppError,
  BadRequestError,
  NotFoundError,
  ConflictError,
  ForbiddenError,
  UnsupportedMediaTypeError,
  ServiceUnavailableError,
} = require("../utils/errors");

const MAX_NOTE_LENGTH = 500;
const MIN_REASON_LENGTH = 3;
const MAX_SEARCH_LENGTH = 100;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

/** The slip's review state, derived from the payment it belongs to */
const SLIP_STATUS_BY_PAYMENT_STATUS = { PENDING: "PENDING", SUCCESS: "APPROVED", FAILED: "REJECTED" };
const PAYMENT_STATUS_BY_SLIP_STATUS = { PENDING: "PENDING", APPROVED: "SUCCESS", REJECTED: "FAILED" };
const SLIP_STATUS_FILTERS = ["ALL", "PENDING", "APPROVED", "REJECTED"];

const round2 = (n) => Math.round(n * 100) / 100;
const toNumber = (v) => (v === null || v === undefined ? 0 : Number(v));

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function parseId(val, label) {
  const str = String(val ?? "").trim();
  if (!/^\d+$/.test(str) || parseInt(str, 10) <= 0) {
    throw new BadRequestError(`Invalid ${label}. ID must be a positive integer`);
  }
  return parseInt(str, 10);
}

function hasValue(val) {
  return val !== undefined && val !== null && String(val).trim() !== "";
}

/** An optional free-text note: trimmed, length-limited, null when empty */
function parseNote(val, label = "Note") {
  if (val === undefined || val === null) return null;
  if (typeof val !== "string") throw new BadRequestError(`${label} must be text`);
  const text = val.trim();
  if (!text) return null;
  if (text.length > MAX_NOTE_LENGTH) {
    throw new BadRequestError(`${label} must be ${MAX_NOTE_LENGTH} characters or fewer`);
  }
  return text;
}

/** The name shown back to people: no path parts, no control characters, bounded */
function sanitizeDisplayName(originalName) {
  const base = path.basename(String(originalName || "")).replace(/[\u0000-\u001f"\\/<>:*?|]+/g, "_").trim();
  return base.slice(0, 120) || "slip";
}

function generateSlipReference() {
  return `SLP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

/**
 * Database problems worth a plain message. The slip table is created by a migration; if it has not been run
 * yet, say so plainly instead of leaking a database error.
 */
function translateDbError(err) {
  const message = String((err && err.message) || "");
  if (err && err.code === "P2028") {
    return new ServiceUnavailableError("The database is taking too long to respond. Please try again in a moment.");
  }
  const missingTable =
    err &&
    (err.code === "P2021" ||
      err.code === "P2022" ||
      (/payment_slips/.test(message) && /does not exist/i.test(message)));
  if (missingTable) {
    return new ServiceUnavailableError(
      "Bank slip support is not set up on this server yet. Ask the administrator to run the latest database migration."
    );
  }
  return err;
}

async function guard(fn) {
  try {
    return await fn();
  } catch (err) {
    throw translateDbError(err);
  }
}

function requireRole(user, role, message) {
  if (!user || user.role !== role) throw new ForbiddenError(message);
}

/* ------------------------------------------------------------------ */
/* Presentation                                                        */
/* ------------------------------------------------------------------ */

function baseDto(slip) {
  const payment = slip.payment;
  return {
    slipId: slip.slipId,
    paymentId: slip.paymentId,
    enrollmentId: payment.enrollmentId,
    installmentId: slip.installmentId ?? null,
    target: slip.installmentId ? "INSTALLMENT" : "COURSE_FEE",
    installmentNo: slip.installment ? slip.installment.installmentNo : null,
    status: SLIP_STATUS_BY_PAYMENT_STATUS[payment.status] || "PENDING",
    amount: round2(toNumber(payment.amount)),
    fileName: slip.fileName,
    mimeType: slip.mimeType,
    fileSize: slip.fileSize,
    studentNote: slip.studentNote ?? null,
    uploadedAt: slip.uploadedAt,
    reviewedAt: slip.reviewedAt ?? null,
    reviewNote: slip.reviewNote ?? null,
  };
}

/** What a student sees of their own slip */
function toStudentDto(slip) {
  const enrollment = slip.payment.enrollment;
  return {
    ...baseDto(slip),
    courseName: enrollment.batch?.course?.courseName || null,
    batchName: enrollment.batch?.batchName || null,
  };
}

/** What an admin sees: the student, course and batch, and who reviewed it */
function toAdminDto(slip) {
  const { payment } = slip;
  const enrollment = payment.enrollment;
  const student = enrollment.student;
  return {
    ...baseDto(slip),
    transactionRef: payment.transactionRef,
    paymentMethod: payment.paymentMethod,
    student: {
      studentId: enrollment.studentId,
      studentCode: student?.studentCode || null,
      fullName: student?.user?.fullName || null,
      email: student?.user?.email || null,
      phone: student?.user?.phone || null,
    },
    course: {
      courseId: enrollment.batch?.courseId ?? null,
      courseName: enrollment.batch?.course?.courseName || null,
    },
    batch: {
      batchId: enrollment.batchId ?? null,
      batchName: enrollment.batch?.batchName || null,
    },
    reviewedBy: slip.reviewer ? { userId: slip.reviewer.userId, fullName: slip.reviewer.fullName } : null,
  };
}

/* ------------------------------------------------------------------ */
/* Service                                                             */
/* ------------------------------------------------------------------ */

class PaymentSlipService {
  /**
   * A student uploads a slip.
   * @param {{ studentId: string|number, requestingUser: object, body: object, file: { buffer: Buffer, originalname: string } | undefined }} input
   * @returns {Promise<object>} the new slip, as the student sees it
   */
  async submitSlip({ studentId, requestingUser, body = {}, file }) {
    const targetStudentId = parseId(studentId, "student ID");
    // Route middleware already enforces this; kept so the service is safe on its own
    if (!requestingUser || requestingUser.role !== "STUDENT" || requestingUser.studentId !== targetStudentId) {
      throw new ForbiddenError("Access denied: you can only upload slips for your own payments");
    }

    if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
      throw new BadRequestError("Please choose your bank slip (a JPG, PNG, WEBP or PDF file)");
    }
    if (file.buffer.length > maxSlipBytes()) {
      throw new AppError(`The slip is too large. The limit is ${maxSlipBytes() / (1024 * 1024)}MB`, 413);
    }
    // Judge the file by its bytes, never by the name or type the browser claims
    const type = detectSlipFileType(file.buffer);
    if (!type) {
      throw new UnsupportedMediaTypeError("Only JPG, PNG, WEBP or PDF files can be uploaded as a bank slip");
    }

    const wantsInstallment = hasValue(body.installmentId);
    const wantsEnrollment = hasValue(body.enrollmentId);
    if (wantsInstallment === wantsEnrollment) {
      throw new BadRequestError("Choose what you are paying: one installment, or your course fee");
    }
    const studentNote = parseNote(body.note);

    const target = await guard(() =>
      wantsInstallment
        ? this.resolveInstallmentTarget(targetStudentId, parseId(body.installmentId, "installment ID"))
        : this.resolveEnrollmentTarget(targetStudentId, parseId(body.enrollmentId, "enrollment ID"))
    );

    const fileKey = await slipStorage.saveSlip({ buffer: file.buffer, ext: type.ext, mime: type.mime });
    const fileData = {
      fileKey,
      fileName: sanitizeDisplayName(file.originalname),
      mimeType: type.mime,
      fileSize: file.buffer.length,
      studentNote,
    };

    try {
      const slip = target.installmentId
        ? await slipRepository.createInstallmentSlip({
            enrollmentId: target.enrollmentId,
            installmentId: target.installmentId,
            amount: target.amount,
            paymentMethod: BANK_TRANSFER_METHOD,
            transactionRef: generateSlipReference(),
            file: fileData,
          })
        : await slipRepository.createEnrollmentSlip({
            enrollmentId: target.enrollmentId,
            amount: target.amount,
            paymentMethod: BANK_TRANSFER_METHOD,
            transactionRef: generateSlipReference(),
            file: fileData,
            onlineMethod: ONLINE_PAYMENT_METHOD,
            onlinePendingSince: new Date(Date.now() - PENDING_PAYMENT_TTL_MS),
          });
      return toStudentDto(slip);
    } catch (err) {
      // Nothing was saved, so do not leave the file behind
      await slipStorage.deleteSlip(fileKey);
      throw translateDbError(err);
    }
  }

  /**
   * Work out what an uploaded slip pays when it is for one installment.
   * @private
   */
  async resolveInstallmentTarget(studentId, installmentId) {
    let installment = await paymentRepository.findInstallmentForPayment(installmentId);
    // A missing installment and someone else's installment look identical on purpose
    if (!installment || installment.enrollment.studentId !== studentId) {
      throw new NotFoundError("Installment not found");
    }
    if (installment.status === "PAID") {
      throw new ConflictError("This installment has already been paid");
    }

    const attached = installment.payment;
    if (attached) {
      if (attached.status === "SUCCESS") {
        throw new ConflictError("This installment has already been paid");
      }
      if (attached.status === "PENDING") {
        if (attached.paymentMethod !== ONLINE_PAYMENT_METHOD) {
          throw new ConflictError("A bank slip for this installment is already awaiting approval");
        }
        if (Date.now() - new Date(attached.paidAt).getTime() < PENDING_PAYMENT_TTL_MS) {
          throw new ConflictError(
            "An online payment for this installment is in progress. Please wait a few minutes and try again."
          );
        }
        // Abandoned online checkout: close it so the slip can take its place
        await paymentRepository.settlePendingPayment(attached.paymentId, "FAILED");
      }
      await paymentRepository.releaseInstallment(installmentId);
    }

    // The offer ended before the student started paying: installments move to the main price
    if (await coursePriceService.expireOfferIfUnpaid(installment.enrollmentId)) {
      installment = await paymentRepository.findInstallmentForPayment(installmentId);
    }

    const amount = round2(toNumber(installment.amountDue));
    if (!(amount > 0)) throw new BadRequestError("This installment has no amount to pay");

    return { enrollmentId: installment.enrollmentId, installmentId, amount };
  }

  /**
   * Work out what an uploaded slip pays when it is for the course fee of an
   * enrollment that has no installment plan.
   * @private
   */
  async resolveEnrollmentTarget(studentId, enrollmentId) {
    const enrollment = await paymentRepository.findEnrollmentForPayment(enrollmentId);
    if (!enrollment || enrollment.studentId !== studentId) {
      throw new NotFoundError("Enrollment not found");
    }
    if (enrollment.paymentInstallments.length > 0) {
      throw new ConflictError("This course has an installment plan. Please pay it one installment at a time.");
    }

    // The student's agreed price (offer or main price for their team); Course.price for older enrollments.
    // After an unpaid offer ended this is already the main price.
    const price = round2(coursePriceService.priceDue(enrollment).amount);
    if (!(price > 0)) throw new BadRequestError("This course has no fee to pay");
    const paid = round2(
      enrollment.payments.filter((p) => p.status === "SUCCESS").reduce((sum, p) => sum + toNumber(p.amount), 0)
    );
    const balance = round2(price - paid);
    if (!(balance > 0)) throw new ConflictError("This course has already been paid in full");

    for (const attempt of enrollment.payments) {
      if (attempt.status !== "PENDING") continue;
      if (attempt.paymentMethod !== ONLINE_PAYMENT_METHOD) {
        throw new ConflictError("A bank slip for this course is already awaiting approval");
      }
      if (Date.now() - new Date(attempt.paidAt).getTime() < PENDING_PAYMENT_TTL_MS) {
        throw new ConflictError(
          "An online payment for this course is in progress. Please wait a few minutes and try again."
        );
      }
      await paymentRepository.settlePendingPayment(attempt.paymentId, "FAILED");
    }

    return { enrollmentId, installmentId: null, amount: balance };
  }

  /**
   * A student's own slips, newest first
   */
  async listStudentSlips({ studentId, requestingUser }) {
    const targetStudentId = parseId(studentId, "student ID");
    if (!requestingUser || requestingUser.role !== "STUDENT" || requestingUser.studentId !== targetStudentId) {
      throw new ForbiddenError("Access denied: you can only view your own slips");
    }
    const slips = await guard(() => slipRepository.findSlipsByStudent(targetStudentId));
    return slips.map(toStudentDto);
  }

  /**
   * Admin: slips with filters, pagination and a count per review state
   */
  async listSlips(filters = {}) {
    const rawStatus = String(filters.status ?? "ALL").trim().toUpperCase();
    if (!SLIP_STATUS_FILTERS.includes(rawStatus)) {
      throw new BadRequestError(`Invalid status. Allowed: ${SLIP_STATUS_FILTERS.join(", ")}`);
    }

    const optionalInt = (val, name) => {
      if (!hasValue(val)) return undefined;
      if (Array.isArray(val)) throw new BadRequestError(`Query parameter '${name}' must be a single value`);
      return parseId(val, name);
    };
    const page = optionalInt(filters.page, "page") ?? 1;
    const limit = Math.min(optionalInt(filters.limit, "limit") ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    const courseId = optionalInt(filters.courseId, "courseId");
    const batchId = optionalInt(filters.batchId, "batchId");

    const search = hasValue(filters.search) ? String(filters.search).trim() : "";
    if (search.length > MAX_SEARCH_LENGTH) {
      throw new BadRequestError(`Search must be ${MAX_SEARCH_LENGTH} characters or fewer`);
    }

    // Filters that apply to the payment behind each slip (everything except the status)
    const paymentWhere = { ...paymentRepository.enrollmentScope({ courseId, batchId }) };
    if (search) {
      const contains = { contains: search, mode: "insensitive" };
      paymentWhere.OR = [
        { transactionRef: contains },
        { slip: { fileName: contains } },
        { enrollment: { student: { studentCode: contains } } },
        { enrollment: { student: { user: { fullName: contains } } } },
        { enrollment: { student: { user: { email: contains } } } },
      ];
    }

    const statusFilter = rawStatus === "ALL" ? {} : { status: PAYMENT_STATUS_BY_SLIP_STATUS[rawStatus] };

    const [{ slips, total }, groups] = await guard(() =>
      Promise.all([
        slipRepository.findSlips({
          where: { payment: { ...paymentWhere, ...statusFilter } },
          skip: (page - 1) * limit,
          take: limit,
        }),
        slipRepository.countSlipsByPaymentStatus(paymentWhere),
      ])
    );

    const counts = { ALL: 0, PENDING: 0, APPROVED: 0, REJECTED: 0 };
    for (const group of groups) {
      const key = SLIP_STATUS_BY_PAYMENT_STATUS[group.status];
      if (key) {
        counts[key] += group._count._all;
        counts.ALL += group._count._all;
      }
    }

    return {
      slips: slips.map(toAdminDto),
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
      counts,
    };
  }

  /**
   * The slip file itself. Admins may open any slip; a student only their own.
   * Both a missing slip and someone else's slip answer 404.
   */
  async getSlipFile({ slipId, requestingUser }) {
    const id = parseId(slipId, "slip ID");
    if (!requestingUser || (requestingUser.role !== "ADMIN" && requestingUser.role !== "STUDENT")) {
      throw new ForbiddenError("Access denied");
    }

    const slip = await guard(() => slipRepository.findSlipById(id));
    if (!slip) throw new NotFoundError("Slip not found");
    if (requestingUser.role === "STUDENT" && slip.payment.enrollment.studentId !== requestingUser.studentId) {
      throw new NotFoundError("Slip not found");
    }

    let buffer;
    try {
      buffer = await slipStorage.readSlip(slip.fileKey);
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.name === "NoSuchKey")) {
        throw new NotFoundError("The slip file is no longer available");
      }
      throw err;
    }

    return { buffer, mimeType: slip.mimeType, fileName: slip.fileName };
  }

  /**
   * Admin approves a slip: the payment is recorded as successful.
   */
  async approveSlip({ slipId, requestingUser, note }) {
    return this.reviewSlip("APPROVE", { slipId, requestingUser, note: parseNote(note, "Note") });
  }

  /**
   * Admin rejects a slip; the student is told why and can upload another.
   */
  async rejectSlip({ slipId, requestingUser, reason }) {
    const text = parseNote(reason, "Reason");
    if (!text || text.length < MIN_REASON_LENGTH) {
      throw new BadRequestError("Please give a reason so the student knows what to fix");
    }
    return this.reviewSlip("REJECT", { slipId, requestingUser, note: text });
  }

  /** @private */
  async reviewSlip(decision, { slipId, requestingUser, note }) {
    requireRole(requestingUser, "ADMIN", "Access denied: only administrators can review slips");
    const id = parseId(slipId, "slip ID");

    const { outcome } = await guard(() =>
      slipRepository.reviewSlip({ slipId: id, decision, adminUserId: requestingUser.userId, note })
    );

    let message;
    switch (outcome) {
      case "APPLIED":
        message = decision === "APPROVE" ? "Slip approved. The payment has been recorded." : "Slip rejected.";
        break;
      case "NOT_FOUND":
        throw new NotFoundError("Slip not found");
      case "ALREADY_APPROVED":
        if (decision === "REJECT") throw new ConflictError("This slip was already approved");
        message = "This slip was already approved.";
        break;
      case "ALREADY_REJECTED":
        if (decision === "APPROVE") {
          throw new ConflictError("This slip was already rejected. Ask the student to upload a new slip.");
        }
        message = "This slip was already rejected.";
        break;
      case "TARGET_PAID_ELSEWHERE":
        throw new ConflictError(
          "This installment has already been paid another way, so approving would count it twice. Reject this slip instead."
        );
      case "TARGET_GONE":
        throw new ConflictError("The installment this slip was for no longer exists.");
      default:
        throw new AppError("Could not review the slip", 500);
    }

    const slip = await guard(() => slipRepository.findSlipById(id));
    return { message, data: toAdminDto(slip), alreadyReviewed: outcome !== "APPLIED" };
  }
}

module.exports = new PaymentSlipService();
module.exports.toAdminDto = toAdminDto;
module.exports.toStudentDto = toStudentDto;
