const prisma = require("../config/db");
const { ConflictError } = require("../utils/errors");
const { PAYMENT_TRANSACTION_OPTIONS } = require("../config/paymentConstants");
const coursePriceRepository = require("./coursePrice.repository");

/** Interactive transaction with timeouts that suit a remote database */
const runTransaction = (fn) => prisma.$transaction(fn, PAYMENT_TRANSACTION_OPTIONS);

/**
 * Everything the API needs to describe a slip: its payment, who paid, for which
 * course / batch / installment, and who reviewed it.
 */
const SLIP_INCLUDE = {
  payment: {
    select: {
      paymentId: true,
      enrollmentId: true,
      amount: true,
      paymentMethod: true,
      transactionRef: true,
      status: true,
      paidAt: true,
      enrollment: {
        select: {
          enrollmentId: true,
          studentId: true,
          batchId: true,
          student: {
            select: {
              studentId: true,
              studentCode: true,
              user: { select: { fullName: true, email: true, phone: true } },
            },
          },
          batch: {
            select: {
              batchId: true,
              batchName: true,
              courseId: true,
              course: { select: { courseName: true } },
            },
          },
        },
      },
    },
  },
  installment: {
    select: { installmentId: true, installmentNo: true, amountDue: true, dueDate: true },
  },
  reviewer: { select: { userId: true, fullName: true } },
};

class PaymentSlipRepository {
  /**
   * Create a PENDING payment for one installment together with its slip.
   * The installment is claimed in the same transaction, and only while it is
   * unpaid and has no payment attached, so two simultaneous uploads cannot both win.
   * @throws {ConflictError}
   */
  async createInstallmentSlip({ enrollmentId, installmentId, amount, paymentMethod, transactionRef, file }) {
    return runTransaction(async (tx) => {
      const payment = await tx.payment.create({
        data: { enrollmentId, amount, paymentMethod, transactionRef, status: "PENDING" },
      });

      const claimed = await tx.paymentInstallment.updateMany({
        where: { installmentId, status: { not: "PAID" }, paymentId: null },
        data: { paymentId: payment.paymentId },
      });
      if (claimed.count !== 1) {
        throw new ConflictError("A payment for this installment is already in progress or has been completed");
      }

      return tx.paymentSlip.create({
        data: {
          paymentId: payment.paymentId,
          installmentId,
          fileKey: file.fileKey,
          fileName: file.fileName,
          mimeType: file.mimeType,
          fileSize: file.fileSize,
          studentNote: file.studentNote,
        },
        include: SLIP_INCLUDE,
      });
    });
  }

  /**
   * Create a PENDING payment plus slip for the remaining fee of an enrollment
   * that has no installment plan. Attempts are serialised per enrollment with an
   * advisory lock. A pending bank slip always blocks; a pending online attempt
   * blocks only while it is recent.
   * @throws {ConflictError}
   */
  async createEnrollmentSlip({
    enrollmentId,
    amount,
    paymentMethod,
    transactionRef,
    file,
    onlineMethod,
    onlinePendingSince,
  }) {
    return runTransaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${enrollmentId})`;

      const blocking = await tx.payment.count({
        where: {
          enrollmentId,
          status: "PENDING",
          OR: [{ paymentMethod: { not: onlineMethod } }, { paidAt: { gte: onlinePendingSince } }],
        },
      });
      if (blocking > 0) {
        throw new ConflictError("A payment for this course is already awaiting approval or in progress");
      }

      const payment = await tx.payment.create({
        data: { enrollmentId, amount, paymentMethod, transactionRef, status: "PENDING" },
      });

      return tx.paymentSlip.create({
        data: {
          paymentId: payment.paymentId,
          installmentId: null,
          fileKey: file.fileKey,
          fileName: file.fileName,
          mimeType: file.mimeType,
          fileSize: file.fileSize,
          studentNote: file.studentNote,
        },
        include: SLIP_INCLUDE,
      });
    });
  }

  /**
   * One page of slips, newest first
   * @param {{ where: object, skip: number, take: number }} query
   */
  async findSlips({ where, skip, take }) {
    const [slips, total] = await Promise.all([
      prisma.paymentSlip.findMany({
        where,
        skip,
        take,
        orderBy: { uploadedAt: "desc" },
        include: SLIP_INCLUDE,
      }),
      prisma.paymentSlip.count({ where }),
    ]);
    return { slips, total };
  }

  /**
   * How many slips are in each payment status, for a payment-level filter
   * (course / batch / search) that ignores the status itself
   * @param {object} paymentWhere
   */
  async countSlipsByPaymentStatus(paymentWhere) {
    return prisma.payment.groupBy({
      by: ["status"],
      where: { ...paymentWhere, slip: { isNot: null } },
      _count: { _all: true },
    });
  }

  async findSlipById(slipId) {
    return prisma.paymentSlip.findUnique({ where: { slipId }, include: SLIP_INCLUDE });
  }

  /** Every slip a student has uploaded, newest first */
  async findSlipsByStudent(studentId) {
    return prisma.paymentSlip.findMany({
      where: { payment: { enrollment: { studentId } } },
      orderBy: { uploadedAt: "desc" },
      include: SLIP_INCLUDE,
    });
  }

  /**
   * Approve or reject a PENDING slip, atomically.
   *
   *  APPROVE: the payment becomes SUCCESS (paid now) and its installment PAID.
   *           Refused when that installment was settled by a different payment
   *           meanwhile (approving would count the same money twice).
   *  REJECT : the payment becomes FAILED and the installment is released so the
   *           student can pay again.
   *
   * The payment's own status is the source of truth, so a slip can be reviewed
   * only once even if two admins click at the same moment.
   *
   * @returns {Promise<{ outcome: "APPLIED" | "NOT_FOUND" | "ALREADY_APPROVED" | "ALREADY_REJECTED" | "TARGET_PAID_ELSEWHERE" | "TARGET_GONE" }>}
   */
  async reviewSlip({ slipId, decision, adminUserId, note, now = new Date() }) {
    return runTransaction(async (tx) => {
      const slip = await tx.paymentSlip.findUnique({
        where: { slipId },
        select: {
          slipId: true,
          paymentId: true,
          installmentId: true,
          uploadedAt: true,
          payment: { select: { status: true, enrollmentId: true } },
        },
      });
      if (!slip) return { outcome: "NOT_FOUND" };

      if (slip.payment.status !== "PENDING") {
        return { outcome: slip.payment.status === "SUCCESS" ? "ALREADY_APPROVED" : "ALREADY_REJECTED" };
      }

      if (decision === "APPROVE" && slip.installmentId) {
        const installment = await tx.paymentInstallment.findUnique({
          where: { installmentId: slip.installmentId },
          select: { status: true, paymentId: true },
        });
        if (!installment) return { outcome: "TARGET_GONE" };
        if (installment.status === "PAID" && installment.paymentId !== slip.paymentId) {
          return { outcome: "TARGET_PAID_ELSEWHERE" };
        }
      }

      const claimed = await tx.payment.updateMany({
        where: { paymentId: slip.paymentId, status: "PENDING" },
        data: decision === "APPROVE" ? { status: "SUCCESS", paidAt: now } : { status: "FAILED" },
      });
      if (claimed.count !== 1) {
        // Another reviewer got there between our read and our write
        const latest = await tx.payment.findUnique({ where: { paymentId: slip.paymentId }, select: { status: true } });
        return { outcome: latest && latest.status === "SUCCESS" ? "ALREADY_APPROVED" : "ALREADY_REJECTED" };
      }

      if (decision === "APPROVE") {
        // Uploaded while the offer ran -> the offer price is kept, however long the review took
        await coursePriceRepository.lockOfferPrice(slip.payment.enrollmentId, slip.uploadedAt, tx);
        if (slip.installmentId) {
          await tx.paymentInstallment.updateMany({
            where: { installmentId: slip.installmentId, status: { not: "PAID" } },
            data: { status: "PAID", paymentId: slip.paymentId },
          });
        }
      } else {
        await tx.paymentInstallment.updateMany({
          where: { paymentId: slip.paymentId, status: { not: "PAID" } },
          data: { paymentId: null },
        });
      }

      await tx.paymentSlip.update({
        where: { slipId },
        data: { reviewedBy: adminUserId, reviewedAt: now, reviewNote: note ?? null },
      });

      return { outcome: "APPLIED" };
    });
  }
}

module.exports = new PaymentSlipRepository();
