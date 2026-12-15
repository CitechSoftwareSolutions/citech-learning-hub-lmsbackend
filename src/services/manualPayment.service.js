const crypto = require("crypto");
const prisma = require("../config/db");
const coursePriceService = require("./coursePrice.service");
const { PAYMENT_TYPES, PLAN_NAMES, splitFee, scheduleFrom } = require("../utils/registrationInstallments");
const { BadRequestError, ConflictError, NotFoundError } = require("../utils/errors");

/**
 * Payments an admin records by hand: money a student paid the academy directly (cash, a bank
 * transfer the admin checked, and so on), for example after the admin added them to a batch.
 *
 * What is recorded depends on the enrollment:
 *   NEW          nothing paid yet: the admin chooses full payment, 2 installments or monthly (the
 *                plans the course allows, split as on the website), or keeps the unpaid plan set
 *                when the student was added (CURRENT); the full fee or the first installment is
 *                recorded and the rest fall due every 30 days
 *   INSTALLMENT  a plan exists: the next unpaid installment is recorded
 *   BALANCE      part paid without a plan: the rest of the fee is recorded
 *   PAID         nothing left to pay
 */

const METHODS = ["Cash", "Bank Transfer", "Card", "Cheque", "Online"];
const DAY_MS = 24 * 60 * 60 * 1000;
const round2 = (n) => Math.round(Number(n) * 100) / 100;

const enrollmentSelect = {
  enrollmentId: true,
  studentId: true,
  status: true,
  enrolledAt: true,
  listPrice: true,
  offerPrice: true,
  priceLockedAt: true,
  courseOffer: { select: { startsAt: true, endsAt: true, cancelledAt: true } },
  student: { select: { user: { select: { fullName: true } } } },
  batch: {
    select: {
      batchName: true,
      course: {
        select: {
          courseId: true,
          courseName: true,
          price: true,
          currencyCode: true,
          durationWeeks: true,
          paymentOptions: { where: { isEnabled: true }, select: { paymentType: true } },
        },
      },
    },
  },
  payments: { select: { paymentId: true, amount: true, status: true, paymentMethod: true } },
  paymentInstallments: {
    orderBy: { installmentNo: "asc" },
    select: {
      installmentId: true,
      installmentNo: true,
      amountDue: true,
      dueDate: true,
      status: true,
      plan: { select: { planName: true } },
    },
  },
};

function parseId(value) {
  const id = Number.parseInt(String(value ?? "").trim(), 10);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestError("Invalid enrollment ID");
  return id;
}

async function loadEnrollment(db, enrollmentId) {
  const enrollment = await db.enrollment.findUnique({ where: { enrollmentId }, select: enrollmentSelect });
  if (!enrollment) throw new NotFoundError("Enrollment not found");
  return enrollment;
}

/** The plans this enrollment's course allows (full payment always) */
function allowedPlans(course) {
  const enabled = new Set((course.paymentOptions || []).map((o) => o.paymentType));
  return PAYMENT_TYPES.filter((t) => t === "FULL_PAYMENT" || enabled.has(t));
}

/** What can be recorded for this enrollment, worked out at `at` (the day the money was paid) */
function situation(enrollment, at = new Date()) {
  const course = enrollment.batch.course;
  const price = coursePriceService.priceDue(enrollment, at);
  const total = round2(price.amount);
  const paid = round2(
    enrollment.payments.filter((p) => p.status === "SUCCESS").reduce((s, p) => s + Number(p.amount), 0)
  );
  const pendingSlip = enrollment.payments.some((p) => p.status === "PENDING");
  const unpaid = enrollment.paymentInstallments.filter((i) => i.status !== "PAID");

  const hasPlan = enrollment.paymentInstallments.length > 0;
  const untouchedPlan = hasPlan && unpaid.length === enrollment.paymentInstallments.length;

  let mode;
  if (paid <= 0 && (!hasPlan || untouchedPlan)) mode = total > 0 || hasPlan ? "NEW" : "PAID";
  else if (hasPlan) mode = unpaid.length > 0 ? "INSTALLMENT" : "PAID";
  else mode = total - paid > 0.004 ? "BALANCE" : "PAID";

  const plans = [];
  if (mode === "NEW" && hasPlan) {
    // The plan set when the student was added (it may have its own amounts or dates)
    plans.push({
      paymentType: "CURRENT",
      label: `Keep the current plan (${enrollment.paymentInstallments[0].plan?.planName || "set when added"})`,
      amountNow: round2(enrollment.paymentInstallments[0].amountDue),
      parts: enrollment.paymentInstallments.map((i) => ({
        installmentNo: i.installmentNo,
        amount: round2(i.amountDue),
        dueDate: i.dueDate,
      })),
    });
  }
  if (mode === "NEW" && total > 0) {
    for (const paymentType of allowedPlans(course)) {
      const parts = splitFee({ paymentType, total, durationWeeks: course.durationWeeks });
      plans.push({ paymentType, label: PLAN_NAMES[paymentType], amountNow: parts[0].amount, parts });
    }
  }

  return {
    enrollmentId: enrollment.enrollmentId,
    studentName: enrollment.student?.user?.fullName || null,
    courseName: course.courseName,
    batchName: enrollment.batch.batchName,
    currencyCode: course.currencyCode || "LKR",
    mode,
    total,
    priceSource: price.source,
    paid,
    balance: round2(
      Math.max(0, mode === "INSTALLMENT" ? unpaid.reduce((sum, i) => sum + Number(i.amountDue), 0) : total - paid)
    ),
    pendingSlip,
    plans,
    nextInstallment:
      mode === "INSTALLMENT"
        ? {
            installmentId: unpaid[0].installmentId,
            installmentNo: unpaid[0].installmentNo,
            of: enrollment.paymentInstallments.length,
            amount: round2(unpaid[0].amountDue),
            dueDate: unpaid[0].dueDate,
          }
        : null,
    methods: METHODS,
  };
}

function parsePaidAt(value, enrollment) {
  if (value === undefined || value === null || value === "") return new Date();
  const s = String(value).trim();
  const today = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
  // Today means now. An earlier plain date is that (Sri Lanka) day at its end, but never before
  // the student was enrolled: the price they agreed to is the one in force from then on.
  let date;
  if (s === today) date = new Date();
  else if (/^\d{4}-\d{2}-\d{2}$/.test(s)) date = new Date(`${s}T23:59:00+05:30`);
  else date = new Date(s);
  if (Number.isNaN(date.getTime())) throw new BadRequestError("Enter a valid payment date");
  if (date.getTime() > Date.now() + DAY_MS / 2) throw new BadRequestError("The payment date cannot be in the future");
  if (date.getTime() < new Date(enrollment.enrolledAt).getTime() - 60 * DAY_MS) {
    throw new BadRequestError("The payment date is too long before the student was enrolled");
  }
  if (date > new Date()) return new Date();
  const enrolledAt = new Date(enrollment.enrolledAt);
  return date < enrolledAt ? enrolledAt : date;
}

function describe(now, paymentType, enrollment) {
  if (now.mode === "BALANCE") return "the rest of the fee";
  const of = now.mode === "INSTALLMENT" ? now.nextInstallment.of : paymentType === "CURRENT" ? enrollment.paymentInstallments.length : null;
  const no = now.mode === "INSTALLMENT" ? now.nextInstallment.installmentNo : 1;
  if (of !== null) return of === 1 ? "full payment" : `installment ${no} of ${of}`;
  return paymentType === "FULL_PAYMENT" ? "full payment" : `${PLAN_NAMES[paymentType]}, installment 1`;
}

class ManualPaymentService {
  /** What the Record payment form shows for an enrollment */
  async getOptions(enrollmentIdParam) {
    const enrollment = await loadEnrollment(prisma, parseId(enrollmentIdParam));
    return situation(enrollment);
  }

  /**
   * Record money the student paid the academy directly.
   * @param {*} enrollmentIdParam
   * @param {{ paymentType?: string, paymentMethod: string, reference?: string, paidAt?: string }} body
   */
  async record(enrollmentIdParam, body = {}) {
    const enrollmentId = parseId(enrollmentIdParam);
    const method = METHODS.find((m) => m.toLowerCase() === String(body.paymentMethod || "").trim().toLowerCase());
    if (!method) throw new BadRequestError(`Choose how the student paid: ${METHODS.join(", ")}`);
    const reference = typeof body.reference === "string" ? body.reference.trim().slice(0, 60) : "";
    if (reference && !/^[0-9A-Za-z ._/#-]+$/.test(reference)) {
      throw new BadRequestError("The reference may only have letters, numbers, spaces and . _ / # -");
    }

    return prisma.$transaction(async (tx) => {
      // One recording at a time per enrollment, so a double click cannot record twice
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(733101, ${enrollmentId}::int)`;
      const enrollment = await loadEnrollment(tx, enrollmentId);
      if (enrollment.status !== "ACTIVE") throw new ConflictError("This enrollment is not active");
      const paidAt = parsePaidAt(body.paidAt, enrollment);
      const now = situation(enrollment, paidAt);
      if (now.mode === "PAID") throw new ConflictError("This course is already paid in full");
      if (now.pendingSlip) {
        throw new ConflictError("A bank slip for this course is waiting in Bank Slips. Approve or reject it first.");
      }

      const transactionRef = `MAN-${enrollmentId}-${Date.now().toString(36).toUpperCase()}-${crypto
        .randomBytes(2)
        .toString("hex")
        .toUpperCase()}${reference ? `-${reference.replace(/\s+/g, "")}` : ""}`.slice(0, 120);

      let amount;
      let paymentType = null;
      if (now.mode === "INSTALLMENT") amount = now.nextInstallment.amount;
      else if (now.mode === "BALANCE") amount = now.balance;
      else {
        paymentType = String(body.paymentType || now.plans[0]?.paymentType || "FULL_PAYMENT").toUpperCase();
        if (!now.plans.some((p) => p.paymentType === paymentType)) {
          throw new BadRequestError("This course does not offer that payment plan");
        }
        amount = now.plans.find((p) => p.paymentType === paymentType).amountNow;
      }
      if (!(amount > 0)) throw new BadRequestError("There is no amount to record for this course");

      // A new plan replaces the unpaid one set when the student was added
      if (now.mode === "NEW" && paymentType !== "CURRENT" && enrollment.paymentInstallments.length > 0) {
        await tx.paymentInstallment.deleteMany({ where: { enrollmentId, status: { not: "PAID" }, paymentId: null } });
      }

      const payment = await tx.payment.create({
        data: { enrollmentId, amount, paymentMethod: method, transactionRef, status: "SUCCESS", paidAt },
      });

      const firstUnpaid = enrollment.paymentInstallments.find((i) => i.status !== "PAID");
      if (now.mode === "INSTALLMENT" || paymentType === "CURRENT") {
        await tx.paymentInstallment.update({
          where: { installmentId: now.mode === "INSTALLMENT" ? now.nextInstallment.installmentId : firstUnpaid.installmentId },
          data: { status: "PAID", paymentId: payment.paymentId },
        });
      } else if (now.mode === "NEW" && paymentType !== "FULL_PAYMENT") {
        const course = enrollment.batch.course;
        const parts = scheduleFrom(now.plans.find((p) => p.paymentType === paymentType).parts, paidAt);
        const planFields = {
          courseId: course.courseId,
          planName: PLAN_NAMES[paymentType],
          totalAmount: now.total,
          numInstallments: parts.length,
          status: "ACTIVE",
        };
        const plan =
          (await tx.paymentPlan.findFirst({ where: planFields, orderBy: { planId: "asc" } })) ||
          (await tx.paymentPlan.create({ data: planFields }));
        await tx.paymentInstallment.createMany({
          data: parts.map((p) => ({
            enrollmentId,
            planId: plan.planId,
            installmentNo: p.installmentNo,
            dueDate: p.dueDate,
            amountDue: p.amount,
            status: p.installmentNo === 1 ? "PAID" : "UNPAID",
            paymentId: p.installmentNo === 1 ? payment.paymentId : null,
          })),
        });
      }

      // Paid while the offer ran: the student keeps the offer price for good
      if (now.priceSource === "OFFER") await coursePriceService.lockOfferPrice(tx, enrollmentId, paidAt);

      return {
        payment: {
          paymentId: payment.paymentId,
          amount: Number(payment.amount),
          paymentMethod: payment.paymentMethod,
          transactionRef: payment.transactionRef,
          paidAt: payment.paidAt,
        },
        recorded: describe(now, paymentType, enrollment),
        after: situation(await loadEnrollment(tx, enrollmentId)),
      };
    });
  }
}

module.exports = new ManualPaymentService();
module.exports.situation = situation;
