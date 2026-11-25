const prisma = require("../config/db");
const { ConflictError } = require("../utils/errors");
const { PAYMENT_TRANSACTION_OPTIONS } = require("../config/paymentConstants");
const coursePriceRepository = require("./coursePrice.repository");

/** Interactive transaction with timeouts that suit a remote database */
const runTransaction = (fn) => prisma.$transaction(fn, PAYMENT_TRANSACTION_OPTIONS);

class PaymentRepository {
  async findEnrollmentById(enrollmentId) {
    return prisma.enrollment.findUnique({
      where: { enrollmentId: parseInt(enrollmentId, 10) },
      include: {
        student: {
          include: {
            user: {
              select: {
                fullName: true,
                email: true,
              },
            },
          },
        },
        batch: {
          include: {
            course: true,
          },
        },
      },
    });
  }

  async findPaymentByTransactionRef(transactionRef) {
    return prisma.payment.findUnique({
      where: { transactionRef },
    });
  }

  async findInstallmentsByIds(installmentIds, enrollmentId) {
    return prisma.paymentInstallment.findMany({
      where: {
        installmentId: { in: installmentIds.map(id => parseInt(id, 10)) },
        enrollmentId: parseInt(enrollmentId, 10),
      },
    });
  }

  async findUnpaidInstallmentsByEnrollment(enrollmentId) {
    return prisma.paymentInstallment.findMany({
      where: {
        enrollmentId: parseInt(enrollmentId, 10),
        status: { in: ["UNPAID", "OVERDUE"] },
      },
      orderBy: {
        installmentNo: "asc",
      },
    });
  }

  async createPaymentWithInstallments(paymentData, installmentIdsToPay) {
    return runTransaction(async (tx) => {
      // 1. Create the Payment
      const payment = await tx.payment.create({
        data: {
          enrollmentId: parseInt(paymentData.enrollmentId, 10),
          amount: parseFloat(paymentData.amount),
          paymentMethod: paymentData.paymentMethod,
          transactionRef: paymentData.transactionRef,
          status: paymentData.status || "SUCCESS",
          paidAt: paymentData.paidAt ? new Date(paymentData.paidAt) : new Date(),
          discountOfferId: paymentData.discountOfferId || null,
          discountAmount: paymentData.discountAmount !== undefined && paymentData.discountAmount !== null ? parseFloat(paymentData.discountAmount) : null,
        },
      });

      // A successful payment made while the offer ran keeps the offer price for good
      if (payment.status === "SUCCESS") {
        await coursePriceRepository.lockOfferPrice(payment.enrollmentId, payment.paidAt, tx);
      }

      let updatedInstallments = [];

      // 2. Update status and link payment to installments
      if (installmentIdsToPay && installmentIdsToPay.length > 0) {
        await tx.paymentInstallment.updateMany({
          where: {
            installmentId: { in: installmentIdsToPay.map(id => parseInt(id, 10)) },
          },
          data: {
            status: "PAID",
            paymentId: payment.paymentId,
          },
        });

        // Retrieve updated installments to return in response
        updatedInstallments = await tx.paymentInstallment.findMany({
          where: {
            installmentId: { in: installmentIdsToPay.map(id => parseInt(id, 10)) },
          },
        });
      }

      return { payment, updatedInstallments };
    });
  }

  async findPaymentById(paymentId) {
    return prisma.payment.findUnique({
      where: { paymentId: parseInt(paymentId, 10) },
      include: {
        enrollment: {
          include: {
            student: {
              include: {
                user: {
                  select: {
                    fullName: true,
                    email: true,
                    phone: true,
                  },
                },
              },
            },
            batch: {
              include: {
                course: true,
              },
            },
          },
        },
        paymentInstallments: true,
      },
    });
  }

  async findAndCountPayments({ where, skip, take, orderBy }) {
    const [payments, total] = await Promise.all([
      prisma.payment.findMany({
        where,
        skip,
        take,
        orderBy,
        include: {
          enrollment: {
            include: {
              student: {
                include: {
                  user: {
                    select: {
                      fullName: true,
                      email: true,
                    },
                  },
                },
              },
              batch: {
                include: {
                  course: true,
                },
              },
            },
          },
        },
      }),
      prisma.payment.count({ where }),
    ]);

    return { payments, total };
  }

  async findPaymentPlanById(planId) {
    return prisma.paymentPlan.findUnique({
      where: { planId: parseInt(planId, 10) },
      include: {
        course: true,
      },
    });
  }

  async countInstallmentsByEnrollment(enrollmentId) {
    return prisma.paymentInstallment.count({
      where: { enrollmentId: parseInt(enrollmentId, 10) },
    });
  }

  /**
   * Prisma `where` fragment that limits a Payment / PaymentInstallment query to
   * one course and/or one batch through its enrollment.
   */
  enrollmentScope({ courseId, batchId } = {}) {
    const enrollment = {};
    if (batchId) enrollment.batchId = batchId;
    if (courseId) enrollment.batch = { courseId };
    return Object.keys(enrollment).length > 0 ? { enrollment } : {};
  }

  /**
   * Distinct payment methods used so far, with how many payments used each
   * @returns {Promise<Array<{ paymentMethod: string, _count: { _all: number } }>>}
   */
  async findPaymentMethodGroups() {
    return prisma.payment.groupBy({
      by: ["paymentMethod"],
      _count: { _all: true },
    });
  }

  /**
   * Money collected plus the upcoming / overdue installment totals, computed
   * in the database. Overdue = flagged OVERDUE, or UNPAID and past its due date.
   * @param {{ courseId?: number, batchId?: number, now?: Date }} scope
   */
  async getFinancialSnapshot({ courseId, batchId, now = new Date() } = {}) {
    const scope = this.enrollmentScope({ courseId, batchId });
    const sums = { _sum: { amountDue: true }, _count: { _all: true } };

    const [overdue, upcoming, collected] = await Promise.all([
      prisma.paymentInstallment.aggregate({
        where: { ...scope, OR: [{ status: "OVERDUE" }, { status: "UNPAID", dueDate: { lt: now } }] },
        ...sums,
      }),
      prisma.paymentInstallment.aggregate({
        where: { ...scope, status: "UNPAID", dueDate: { gte: now } },
        ...sums,
      }),
      prisma.payment.aggregate({
        where: { ...scope, status: "SUCCESS" },
        _sum: { amount: true },
        _count: { _all: true },
      }),
    ]);

    return { overdue, upcoming, collected };
  }

  /**
   * Every batch with the raw payment / installment rows of its enrollments,
   * ready to be totalled per batch. Payments can be limited to a paid-at window.
   * @param {{ courseId?: number, startDate?: Date, endDate?: Date }} options
   */
  async findBatchFinancialRows({ courseId, startDate, endDate } = {}) {
    const paymentWhere = {};
    if (startDate || endDate) {
      paymentWhere.paidAt = {};
      if (startDate) paymentWhere.paidAt.gte = startDate;
      if (endDate) paymentWhere.paidAt.lte = endDate;
    }

    return prisma.batch.findMany({
      where: courseId ? { courseId } : {},
      orderBy: [{ courseId: "asc" }, { batchName: "asc" }],
      select: {
        batchId: true,
        batchName: true,
        batchType: true,
        status: true,
        courseId: true,
        course: { select: { courseName: true } },
        enrollments: {
          select: {
            enrollmentId: true,
            payments: {
              where: paymentWhere,
              select: { amount: true, status: true, discountAmount: true },
            },
            paymentInstallments: {
              select: { amountDue: true, status: true, dueDate: true },
            },
          },
        },
      },
    });
  }

  /**
   * An installment with its owner and any payment already attached to it
   * @param {number} installmentId
   */
  async findInstallmentForPayment(installmentId) {
    return prisma.paymentInstallment.findUnique({
      where: { installmentId },
      include: {
        enrollment: {
          select: {
            enrollmentId: true,
            studentId: true,
            status: true,
            batch: {
              select: {
                batchName: true,
                course: { select: { courseName: true } },
              },
            },
          },
        },
        payment: { select: { paymentId: true, status: true, paymentMethod: true, paidAt: true } },
      },
    });
  }

  /**
   * Create a PENDING payment and attach it to the installment it will settle.
   * The attach step only succeeds while the installment is unpaid AND has no
   * payment attached, so two simultaneous attempts cannot both win; the loser
   * throws and its payment row is rolled back.
   * @throws {ConflictError}
   */
  async createPendingInstallmentPayment({ enrollmentId, installmentId, amount, paymentMethod, transactionRef }) {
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

      return payment;
    });
  }

  /**
   * An enrollment with its owner, course fee, installments and payments,
   * for paying the course fee without an installment plan
   * @param {number} enrollmentId
   */
  async findEnrollmentForPayment(enrollmentId) {
    return prisma.enrollment.findUnique({
      where: { enrollmentId },
      select: {
        enrollmentId: true,
        studentId: true,
        status: true,
        listPrice: true,
        offerPrice: true,
        priceLockedAt: true,
        courseOffer: { select: { startsAt: true, endsAt: true, cancelledAt: true } },
        batch: {
          select: {
            batchName: true,
            course: { select: { courseName: true, price: true } },
          },
        },
        paymentInstallments: { select: { installmentId: true } },
        payments: { select: { paymentId: true, amount: true, status: true, paymentMethod: true, paidAt: true } },
      },
    });
  }

  /**
   * Create a PENDING payment for an enrollment's remaining course fee.
   * Attempts are serialised per enrollment with a transaction-scoped advisory
   * lock, and the "already in progress" check is repeated inside it, so two
   * simultaneous clicks cannot both create a payment.
   * @param {{ enrollmentId: number, amount: number, paymentMethod: string, transactionRef: string, pendingSince: Date }} input
   * @throws {ConflictError}
   */
  async createPendingEnrollmentPayment({ enrollmentId, amount, paymentMethod, transactionRef, pendingSince }) {
    return runTransaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${enrollmentId})`;

      // Any pending payment that is not one of our own online attempts (a bank slip) blocks
      // too, however old it is; an online attempt blocks only while it is recent
      const inFlight = await tx.payment.count({
        where: {
          enrollmentId,
          status: "PENDING",
          OR: [{ paymentMethod: { not: paymentMethod } }, { paidAt: { gte: pendingSince } }],
        },
      });
      if (inFlight > 0) {
        throw new ConflictError("A payment for this course is already in progress. Please wait a few minutes and try again.");
      }

      return tx.payment.create({
        data: { enrollmentId, amount, paymentMethod, transactionRef, status: "PENDING" },
      });
    });
  }

  /**
   * Detach whatever payment is attached to an unpaid installment so it can be paid again
   * @param {number} installmentId
   */
  async releaseInstallment(installmentId) {
    return prisma.paymentInstallment.updateMany({
      where: { installmentId, status: { not: "PAID" } },
      data: { paymentId: null },
    });
  }

  /**
   * Finish a PENDING payment.
   *  - SUCCESS: the payment is marked successful (paid now) and its installments become PAID.
   *  - FAILED : the payment is marked failed and its installments are released to be paid again.
   * Idempotent: a payment that is no longer PENDING is returned untouched, so
   * a provider retrying its confirmation cannot apply it twice.
   * @param {number} paymentId
   * @param {"SUCCESS"|"FAILED"} outcome
   * @returns {Promise<object|null>} the payment, or null when it does not exist
   */
  async settlePendingPayment(paymentId, outcome, now = new Date()) {
    return runTransaction(async (tx) => {
      // A pending payment's paidAt is still the moment the student started it
      const started = await tx.payment.findUnique({
        where: { paymentId },
        select: { enrollmentId: true, paidAt: true },
      });

      const claimed = await tx.payment.updateMany({
        where: { paymentId, status: "PENDING" },
        data: outcome === "SUCCESS" ? { status: "SUCCESS", paidAt: now } : { status: "FAILED" },
      });

      if (claimed.count === 1) {
        if (outcome === "SUCCESS") {
          // Started while the offer ran -> the offer price is kept, even if it ended since
          await coursePriceRepository.lockOfferPrice(started.enrollmentId, started.paidAt, tx);
          await tx.paymentInstallment.updateMany({
            where: { paymentId, status: { not: "PAID" } },
            data: { status: "PAID" },
          });
        } else {
          await tx.paymentInstallment.updateMany({
            where: { paymentId, status: { not: "PAID" } },
            data: { paymentId: null },
          });
        }
      }

      return tx.payment.findUnique({ where: { paymentId } });
    });
  }

  async createInstallments(installmentsData) {
    return prisma.paymentInstallment.createMany({
      data: installmentsData,
    });
  }

  async findInstallmentsByEnrollment(enrollmentId) {
    return prisma.paymentInstallment.findMany({
      where: { enrollmentId: parseInt(enrollmentId, 10) },
      orderBy: { installmentNo: "asc" },
    });
  }

  /**
   * Overdue installments (any `where` built around OVERDUE / UNPAID-past-due) with
   * enough of the student, batch and course to show "who owes what" in one row.
   * @param {{ where: object, skip: number, take: number, orderBy: object }} params
   */
  async findAndCountOverdueInstallments({ where, skip, take, orderBy }) {
    const [installments, total] = await Promise.all([
      prisma.paymentInstallment.findMany({
        where,
        skip,
        take,
        orderBy,
        include: {
          enrollment: {
            select: {
              enrollmentId: true,
              studentId: true,
              student: {
                select: {
                  studentCode: true,
                  user: { select: { fullName: true, email: true, phone: true } },
                },
              },
              batch: {
                select: {
                  batchId: true,
                  batchName: true,
                  course: { select: { courseId: true, courseName: true } },
                },
              },
            },
          },
        },
      }),
      prisma.paymentInstallment.count({ where }),
    ]);

    return { installments, total };
  }

  /**
   * Totals for the same overdue `where`, unpaginated: total amount owed, how many
   * installments, and how many distinct students they belong to.
   * @param {object} where
   */
  async getOverdueTotals(where) {
    const rows = await prisma.paymentInstallment.findMany({
      where,
      select: { amountDue: true, enrollment: { select: { studentId: true } } },
    });
    const studentIds = new Set(rows.map((r) => r.enrollment.studentId));
    const totalAmount = rows.reduce((sum, r) => sum + Number(r.amountDue), 0);
    return { totalAmount, totalInstallments: rows.length, studentsAffected: studentIds.size };
  }

  /** One installment with the student and course it belongs to, for extending its deadline */
  async findInstallmentForExtension(installmentId) {
    return prisma.paymentInstallment.findUnique({
      where: { installmentId },
      include: {
        enrollment: {
          select: {
            enrollmentId: true,
            studentId: true,
            batch: { select: { course: { select: { courseName: true } } } },
          },
        },
      },
    });
  }

  /** A student's unpaid installments whose due date has passed, oldest first */
  async findOverdueInstallmentsForStudent(studentId, now = new Date()) {
    return prisma.paymentInstallment.findMany({
      where: {
        enrollment: { studentId },
        status: { not: "PAID" },
        dueDate: { lt: now },
      },
      include: {
        enrollment: {
          select: {
            enrollmentId: true,
            studentId: true,
            batch: { select: { course: { select: { courseName: true } } } },
          },
        },
      },
      orderBy: [{ dueDate: "asc" }, { installmentNo: "asc" }],
    });
  }

  /**
   * Move the due date of unpaid installments to `dueDate`, keeping the date each one
   * had before its first extension and who extended it. An installment flagged OVERDUE
   * goes back to UNPAID: it is no longer late. Paid installments are never touched.
   * @param {Array<{installmentId: number, dueDate: Date, originalDueDate: Date|null}>} installments current values
   * @param {{ dueDate: Date, note: string|null, adminUserId: number, now?: Date }} change
   * @returns {Promise<number>} installments changed
   */
  async extendInstallments(installments, { dueDate, note, adminUserId, now = new Date() }) {
    return prisma.$transaction(async (tx) => {
      let changed = 0;
      for (const inst of installments) {
        const result = await tx.paymentInstallment.updateMany({
          where: { installmentId: inst.installmentId, status: { not: "PAID" } },
          data: {
            dueDate,
            originalDueDate: inst.originalDueDate ?? inst.dueDate,
            extendedAt: now,
            extendedBy: adminUserId,
            extensionNote: note,
          },
        });
        await tx.paymentInstallment.updateMany({
          where: { installmentId: inst.installmentId, status: "OVERDUE" },
          data: { status: "UNPAID" },
        });
        changed += result.count;
      }
      return changed;
    });
  }

  /** Unpaid installments an admin has extended that are still within the extended deadline */
  async findActiveExtensionsForStudent(studentId, now = new Date()) {
    return prisma.paymentInstallment.findMany({
      where: {
        enrollment: { studentId },
        status: { not: "PAID" },
        extendedAt: { not: null },
        dueDate: { gt: now },
      },
      select: {
        installmentId: true,
        installmentNo: true,
        dueDate: true,
        originalDueDate: true,
        enrollment: { select: { batch: { select: { course: { select: { courseName: true } } } } } },
      },
      orderBy: { dueDate: "asc" },
    });
  }
}

module.exports = new PaymentRepository();
