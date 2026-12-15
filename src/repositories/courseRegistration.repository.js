const prisma = require("../config/db");
const { openGroupBatchWhere } = require("../services/batchSchedule.service");
const { splitFee, scheduleFrom, PLAN_NAMES } = require("../utils/registrationInstallments");

const PAID = "PAID";

/** The course fields a registration needs to be priced and described */
const courseSelect = {
  courseId: true,
  courseName: true,
  status: true,
  isFree: true,
  currencyCode: true,
  durationWeeks: true,
  deliveryOptions: { where: { isActive: true }, select: { format: true, mode: true, price: true } },
  paymentOptions: { where: { isEnabled: true }, select: { paymentType: true } },
};

async function findCourse(courseId) {
  return prisma.course.findUnique({ where: { courseId }, select: courseSelect });
}

const withCourse = { course: { select: courseSelect }, bundle: { select: { bundleId: true, title: true } } };

const latestSlip = { slips: { orderBy: { uploadedAt: "desc" }, take: 1 } };

async function findByReference(reference) {
  return prisma.courseRegistration.findUnique({ where: { reference }, include: { ...withCourse, ...latestSlip } });
}

async function findById(registrationId) {
  return prisma.courseRegistration.findUnique({ where: { registrationId }, include: withCourse });
}

async function create(data) {
  return prisma.courseRegistration.create({ data, include: withCourse });
}

async function update(registrationId, data) {
  return prisma.courseRegistration.update({ where: { registrationId }, data, include: withCourse });
}

/** Every registration of one bundle purchase, the lead (first made) first */
async function findBundleGroup(bundleGroup) {
  return prisma.courseRegistration.findMany({
    where: { bundleGroup },
    include: { ...withCourse, ...latestSlip },
    orderBy: { registrationId: "asc" },
  });
}

/** An unpaid bundle purchase of this bundle by the same person, to reuse */
async function findOpenBundleGroup(bundleId, email) {
  const lead = await prisma.courseRegistration.findFirst({
    // Bundles are paid by slip only, so FAILED marks a purchase the student replaced
    where: { bundleId, bundleGroup: { not: null }, status: "PENDING", email: { equals: email, mode: "insensitive" } },
    orderBy: { createdAt: "desc" },
    select: { bundleGroup: true },
  });
  return lead ? findBundleGroup(lead.bundleGroup) : null;
}

/** An unpaid single-course registration by the same person for the same course, to reuse */
async function findOpenRegistration(courseId, email) {
  return prisma.courseRegistration.findFirst({
    where: { courseId, bundleGroup: null, status: { not: PAID }, email: { equals: email, mode: "insensitive" } },
    orderBy: { createdAt: "desc" },
  });
}

async function findPaidRegistration(courseId, email) {
  return prisma.courseRegistration.findFirst({
    where: { courseId, status: PAID, email: { equals: email, mode: "insensitive" } },
  });
}

/** Whether the LMS account with this email is already enrolled in a batch of the course */
async function isEmailEnrolledInCourse(email, courseId) {
  const count = await prisma.enrollment.count({
    where: {
      batch: { courseId },
      status: { not: "COMPLETED" },
      student: { user: { email: { equals: email, mode: "insensitive" } } },
    },
  });
  return count > 0;
}

async function listPaidForWebsiteUser(websiteUserId) {
  return prisma.courseRegistration.findMany({
    where: { websiteUserId, status: PAID },
    orderBy: { paidAt: "desc" },
    include: withCourse,
  });
}

async function listForAdmin({ status, courseId, needsAttention, search, skip, take }) {
  const where = {};
  if (status) where.status = status;
  if (courseId) where.courseId = courseId;
  if (needsAttention) where.needsAttention = { not: null };
  if (search) {
    where.OR = [
      { firstName: { contains: search, mode: "insensitive" } },
      { lastName: { contains: search, mode: "insensitive" } },
      { email: { contains: search, mode: "insensitive" } },
      { phone: { contains: search, mode: "insensitive" } },
    ];
  }
  const [items, total] = await Promise.all([
    prisma.courseRegistration.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take,
      include: { ...withCourse, student: { select: { studentCode: true } } },
    }),
    prisma.courseRegistration.count({ where }),
  ]);
  return { items, total };
}

/**
 * A group batch a newly paid student can join: active, open for access, not
 * finished and with a free place. The latest batch (the one created last) is
 * preferred; when it is full the next newest with a free place is used. When the
 * student chose a schedule, only batches with that schedule label are used.
 */
async function findOpenGroupBatch(tx, courseId, now, scheduleLabel = null) {
  const batches = await tx.batch.findMany({
    where: {
      ...openGroupBatchWhere(now),
      courseId,
      ...(scheduleLabel ? { scheduleLabel: { equals: scheduleLabel, mode: "insensitive" } } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { batchId: "desc" }],
    select: {
      batchId: true,
      batchName: true,
      capacity: true,
      _count: { select: { enrollments: { where: { status: { in: ["ACTIVE", "SUSPENDED"] } } } } },
    },
  });
  return batches.find((b) => b._count.enrollments < b.capacity) || null;
}

/**
 * Mark a registration paid and give the candidate their place, all or nothing.
 *
 * The registration row is locked first, so the same payment confirmed twice at
 * once (two browser tabs, a retry) provisions only once.
 *
 *   1. LMS account: the existing student account with this email is used, or a
 *      new one is created from `newAccount` (prepared by the service: student
 *      code, hashed temporary password).
 *   2. Enrollment: an existing enrollment in the course is reused; otherwise
 *      INDIVIDUAL places get their own batch (as the admin flow does) and GROUP
 *      places join an open group batch. With no open group batch the payment is
 *      still recorded on the registration and `needsAttention` says why.
 *   3. Payment: a SUCCESS payment on the enrollment, and the offer price locked
 *      when the payment was started while the offer was running.
 *
 * @returns {Promise<{registration: object, newlyPaid: boolean, account: {created: boolean, password?: string}|null, batchName: string|null}>}
 */
async function completePaid(registrationId, { newAccount, lockOfferPrice, paymentMethod = "BANK_TRANSFER", transactionRef = null }) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT registration_id FROM course_registrations WHERE registration_id = ${registrationId} FOR UPDATE`;
    const reg = await tx.courseRegistration.findUnique({ where: { registrationId }, include: withCourse });
    if (reg.status === PAID) return { registration: reg, newlyPaid: false, account: null, batchName: null, whatsappUrl: null };

    const now = new Date();
    const team = `${reg.format}_${reg.mode}`;
    let needsAttention = null;
    let account = null;

    // 1. The LMS account
    const user = await tx.user.findFirst({
      where: { email: { equals: reg.email, mode: "insensitive" } },
      include: { student: true },
    });
    let student = user?.student || null;
    if (user && !student) {
      needsAttention = `The email ${reg.email} belongs to a non-student LMS account (${user.role}); enrol the candidate manually.`;
    } else if (!user) {
      const created = await tx.user.create({
        data: {
          fullName: [reg.firstName, reg.lastName].filter(Boolean).join(" "),
          email: reg.email.toLowerCase(),
          phone: reg.phone,
          passwordHash: newAccount.passwordHash,
          role: "STUDENT",
          status: "ACTIVE",
          student: {
            create: {
              studentCode: newAccount.studentCode,
              dob: reg.dob,
              address: [reg.address, reg.country].filter(Boolean).join(", ") || null,
              registrationSource: "SELF_REGISTERED",
            },
          },
        },
        include: { student: true },
      });
      student = created.student;
      account = { created: true, password: newAccount.password, studentCode: newAccount.studentCode };
    } else {
      account = { created: false, studentCode: student.studentCode };
    }

    // 2. The enrollment
    let enrollment = null;
    let createdEnrollment = false;
    let batchName = null;
    let whatsappUrl = null;
    if (student) {
      enrollment = await tx.enrollment.findFirst({
        where: { studentId: student.studentId, batch: { courseId: reg.courseId } },
        include: { batch: { select: { batchName: true, whatsappGroupUrl: true } } },
        orderBy: { enrolledAt: "desc" },
      });

      if (!enrollment) {
        let batchId = null;
        if (reg.mode === "INDIVIDUAL") {
          const batch = await tx.batch.create({
            data: {
              courseId: reg.courseId,
              batchName: `Individual - ${student.studentCode}`,
              startDate: now,
              capacity: 1,
              accessStatus: "OPEN",
              status: "ACTIVE",
            },
          });
          batchId = batch.batchId;
        } else {
          const batch = await findOpenGroupBatch(tx, reg.courseId, now, reg.scheduleLabel);
          if (batch) batchId = batch.batchId;
          else if (reg.scheduleLabel) needsAttention = `No open ${reg.scheduleLabel} batch with a free place; assign the student to a batch.`;
          else needsAttention = "No open group batch with a free place; assign the student to a batch.";
        }

        if (batchId) {
          enrollment = await tx.enrollment.create({
            data: {
              studentId: student.studentId,
              batchId,
              accessStatus: "OPEN",
              status: "ACTIVE",
              team,
              listPrice: reg.listPrice,
              offerPrice: reg.offerPrice,
              courseOfferId: reg.courseOfferId,
            },
            include: { batch: { select: { batchName: true, whatsappGroupUrl: true } } },
          });
          createdEnrollment = true;
        }
      }
      batchName = enrollment?.batch?.batchName || null;
      whatsappUrl = enrollment?.batch?.whatsappGroupUrl || null;
    }

    // 3. The payment (the whole fee, or the first installment of a plan)
    let payment = null;
    if (enrollment) {
      payment = await tx.payment.create({
        data: {
          enrollmentId: enrollment.enrollmentId,
          amount: reg.firstPaymentAmount ?? reg.amount,
          paymentMethod,
          transactionRef: transactionRef || `WEB-${reg.reference}`,
          status: "SUCCESS",
          paidAt: now,
        },
      });
      if (reg.bundleId && reg.offerPrice !== null && createdEnrollment) {
        // A bundle price was checked when the slip was sent (while the bundle ran): keep it for good
        await tx.enrollment.update({ where: { enrollmentId: enrollment.enrollmentId }, data: { priceLockedAt: now } });
      } else if (reg.offerPrice !== null && reg.checkoutAt) {
        await lockOfferPrice(tx, enrollment.enrollmentId, reg.checkoutAt);
      }

      // An installment plan: the first part is paid now, the rest are due every 30 days. Overdue
      // parts lock the student's LMS access (paymentAccess.service) until they are paid.
      if (reg.paymentType && reg.paymentType !== "FULL_PAYMENT") {
        const parts = scheduleFrom(
          splitFee({ paymentType: reg.paymentType, total: Number(reg.amount), durationWeeks: reg.course?.durationWeeks }),
          now
        );
        const planFields = {
          courseId: reg.courseId,
          planName: PLAN_NAMES[reg.paymentType],
          totalAmount: reg.amount,
          numInstallments: parts.length,
          status: "ACTIVE",
        };
        const plan =
          (await tx.paymentPlan.findFirst({ where: planFields, orderBy: { planId: "asc" } })) ||
          (await tx.paymentPlan.create({ data: planFields }));
        await tx.paymentInstallment.createMany({
          data: parts.map((p) => ({
            enrollmentId: enrollment.enrollmentId,
            planId: plan.planId,
            installmentNo: p.installmentNo,
            dueDate: p.dueDate,
            amountDue: p.amount,
            status: p.installmentNo === 1 ? "PAID" : "UNPAID",
            paymentId: p.installmentNo === 1 ? payment.paymentId : null,
          })),
        });
      }
    }

    const registration = await tx.courseRegistration.update({
      where: { registrationId },
      data: {
        status: PAID,
        paidAt: now,
        studentId: student?.studentId ?? null,
        enrollmentId: enrollment?.enrollmentId ?? null,
        paymentId: payment?.paymentId ?? null,
        newAccount: Boolean(account?.created),
        needsAttention,
      },
      include: withCourse,
    });

    return { registration, newlyPaid: true, account, batchName, whatsappUrl };
  });
}

module.exports = {
  findCourse,
  findByReference,
  findById,
  create,
  update,
  findOpenRegistration,
  findBundleGroup,
  findOpenBundleGroup,
  findPaidRegistration,
  isEmailEnrolledInCourse,
  listPaidForWebsiteUser,
  listForAdmin,
  completePaid,
};
