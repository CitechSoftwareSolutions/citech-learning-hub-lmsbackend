const prisma = require("../config/db");

/**
 * The enrollment rule every audience query is built on.
 *
 * Mirrors the rule already used by student recordings and student materials: a
 * student reaches content through an enrollment that is switched on and not
 * suspended. Kept in one place so the three features cannot drift apart.
 */
const ACTIVE_ENROLLMENT = {
  accessStatus: "OPEN",
  status: { in: ["ACTIVE", "COMPLETED"] },
};

/**
 * userIds of every student with an active enrolment in any of the given batches
 * @param {number[]} batchIds
 * @returns {Promise<number[]>}
 */
async function findUserIdsByBatchIds(batchIds) {
  if (!Array.isArray(batchIds) || batchIds.length === 0) return [];

  const enrollments = await prisma.enrollment.findMany({
    where: { ...ACTIVE_ENROLLMENT, batchId: { in: batchIds } },
    select: { student: { select: { userId: true } } },
  });

  return enrollments.map((e) => e.student.userId);
}

/**
 * userIds of every student actively enrolled in any batch of the given courses
 * @param {number[]} courseIds
 * @returns {Promise<number[]>}
 */
async function findUserIdsByCourseIds(courseIds) {
  if (!Array.isArray(courseIds) || courseIds.length === 0) return [];

  const enrollments = await prisma.enrollment.findMany({
    where: { ...ACTIVE_ENROLLMENT, batch: { courseId: { in: courseIds } } },
    select: { student: { select: { userId: true } } },
  });

  return enrollments.map((e) => e.student.userId);
}

/**
 * userIds for explicitly chosen students
 * @param {number[]} studentIds
 * @returns {Promise<number[]>}
 */
async function findUserIdsByStudentIds(studentIds) {
  if (!Array.isArray(studentIds) || studentIds.length === 0) return [];

  const students = await prisma.student.findMany({
    where: { studentId: { in: studentIds } },
    select: { userId: true },
  });

  return students.map((s) => s.userId);
}

/**
 * userIds of every student holding an active account, for an ALL send.
 * Restricted to ACTIVE users so deactivated accounts are not notified.
 * @returns {Promise<number[]>}
 */
async function findAllStudentUserIds() {
  const students = await prisma.student.findMany({
    where: { user: { status: "ACTIVE", role: "STUDENT" } },
    select: { userId: true },
  });

  return students.map((s) => s.userId);
}

/**
 * userIds of students carrying an installment in the given state.
 *
 * OVERDUE and UNPAID map straight onto InstallmentStatus, so the filter is a
 * direct query rather than a per-student evaluation.
 *
 * @param {"OVERDUE"|"UNPAID"} installmentStatus
 * @returns {Promise<number[]>}
 */
async function findUserIdsByInstallmentStatus(installmentStatus) {
  const installments = await prisma.paymentInstallment.findMany({
    where: {
      status: installmentStatus,
      enrollment: { ...ACTIVE_ENROLLMENT },
    },
    select: { enrollment: { select: { student: { select: { userId: true } } } } },
  });

  return installments.map((i) => i.enrollment.student.userId);
}

/**
 * Create an announcement, its audience rules, its attachments and one recipient
 * row per user, in a single transaction.
 *
 * Either the whole announcement lands or none of it does: a half-delivered
 * announcement cannot be corrected after the fact, because students may already
 * have seen it.
 *
 * @param {object} params
 * @returns {Promise<object>}
 */
async function createAnnouncementWithRecipients({
  title,
  message,
  createdBy,
  targetType,
  audiences = [],
  attachments = [],
  recipientUserIds = [],
  emailRequested = false,
}) {
  return await prisma.$transaction(async (tx) => {
    const notification = await tx.notification.create({
      data: {
        title,
        message,
        notifType: "ANNOUNCEMENT",
        targetType,
        createdBy,
        emailRequested,
      },
    });

    if (audiences.length > 0) {
      await tx.announcementAudience.createMany({
        data: audiences.map((a) => ({
          notificationId: notification.notificationId,
          audienceType: a.audienceType,
          targetId: a.targetId ?? null,
          paymentFilter: a.paymentFilter ?? null,
        })),
      });
    }

    if (attachments.length > 0) {
      await tx.notificationAttachment.createMany({
        data: attachments.map((att) => ({
          notificationId: notification.notificationId,
          kind: att.kind,
          fileUrl: att.fileUrl,
          fileName: att.fileName ?? null,
          fileSizeBytes: att.fileSizeBytes ?? null,
          mimeType: att.mimeType ?? null,
        })),
      });
    }

    if (recipientUserIds.length > 0) {
      await tx.notificationRecipient.createMany({
        data: recipientUserIds.map((userId) => ({
          notificationId: notification.notificationId,
          userId,
          isRead: false,
        })),
        skipDuplicates: true,
      });
    }

    return notification;
  });
}

/**
 * Paginated list of announcements with audience, attachment and read counts
 * @param {object} params
 * @returns {Promise<{ total: number, announcements: object[] }>}
 */
async function getAnnouncements({ where = {}, orderBy = { createdAt: "desc" }, skip, take } = {}) {
  const [total, announcements] = await Promise.all([
    prisma.notification.count({ where }),
    prisma.notification.findMany({
      where,
      orderBy,
      ...(skip !== undefined && { skip }),
      ...(take !== undefined && { take }),
      include: {
        creator: { select: { userId: true, fullName: true } },
        audiences: true,
        attachments: true,
        _count: { select: { recipients: true } },
      },
    }),
  ]);

  return { total, announcements };
}

/**
 * A single announcement with everything needed for the detail view
 * @param {number} notificationId
 * @returns {Promise<object|null>}
 */
async function getAnnouncementById(notificationId) {
  return await prisma.notification.findFirst({
    where: { notificationId, notifType: "ANNOUNCEMENT" },
    include: {
      creator: { select: { userId: true, fullName: true } },
      audiences: true,
      attachments: true,
      _count: { select: { recipients: true } },
    },
  });
}

/**
 * How many recipients have opened an announcement
 * @param {number} notificationId
 * @returns {Promise<number>}
 */
async function countReadRecipients(notificationId) {
  return await prisma.notificationRecipient.count({
    where: { notificationId, isRead: true },
  });
}

/**
 * The announcements delivered to one user, newest first.
 *
 * Scoped by notificationRecipient, so a student only ever sees announcements
 * actually addressed to them.
 *
 * @param {object} params
 * @returns {Promise<{ total: number, rows: object[] }>}
 */
async function getAnnouncementsForUser({ userId, skip, take } = {}) {
  const where = {
    userId,
    notification: { notifType: "ANNOUNCEMENT" },
  };

  const [total, rows] = await Promise.all([
    prisma.notificationRecipient.count({ where }),
    prisma.notificationRecipient.findMany({
      where,
      orderBy: { notification: { createdAt: "desc" } },
      ...(skip !== undefined && { skip }),
      ...(take !== undefined && { take }),
      include: {
        notification: {
          include: {
            attachments: true,
            creator: { select: { fullName: true } },
          },
        },
      },
    }),
  ]);

  return { total, rows };
}

/**
 * One delivered announcement for one user, or null when it was not sent to them
 * @param {number} userId
 * @param {number} notificationId
 * @returns {Promise<object|null>}
 */
async function getAnnouncementForUser(userId, notificationId) {
  return await prisma.notificationRecipient.findFirst({
    where: {
      userId,
      notificationId,
      notification: { notifType: "ANNOUNCEMENT" },
    },
    include: {
      notification: {
        include: {
          attachments: true,
          creator: { select: { fullName: true } },
        },
      },
    },
  });
}

/**
 * A single attachment together with the announcement it belongs to
 * @param {number} notificationId
 * @param {number} attachmentId
 * @returns {Promise<object|null>}
 */
async function getAttachment(notificationId, attachmentId) {
  return await prisma.notificationAttachment.findFirst({
    where: { id: attachmentId, notificationId },
  });
}

/**
 * Whether an announcement was delivered to a given user
 * @param {number} userId
 * @param {number} notificationId
 * @returns {Promise<boolean>}
 */
async function isRecipient(userId, notificationId) {
  const row = await prisma.notificationRecipient.findFirst({
    where: { userId, notificationId },
    select: { id: true },
  });
  return Boolean(row);
}

/**
 * Delete an announcement. Audiences, attachments and recipient rows cascade.
 * @param {number} notificationId
 * @returns {Promise<object>}
 */
async function deleteAnnouncement(notificationId) {
  return await prisma.notification.delete({ where: { notificationId } });
}

/**
 * Name and email of the given users, for emailing an announcement. Deactivated accounts are left out.
 * @param {number[]} userIds
 * @returns {Promise<Array<{userId: number, fullName: string, email: string}>>}
 */
async function findEmailTargets(userIds) {
  if (!Array.isArray(userIds) || userIds.length === 0) return [];
  return prisma.user.findMany({
    where: { userId: { in: userIds }, status: "ACTIVE" },
    select: { userId: true, fullName: true, email: true },
  });
}

/**
 * Record how an announcement's email run ended
 * @param {number} notificationId
 * @param {{sent: number, failed: number}} counts
 */
async function recordEmailResult(notificationId, { sent, failed }) {
  return prisma.notification.update({
    where: { notificationId },
    data: { emailSentCount: sent, emailFailedCount: failed, emailFinishedAt: new Date() },
  });
}

module.exports = {
  findEmailTargets,
  recordEmailResult,
  findUserIdsByBatchIds,
  findUserIdsByCourseIds,
  findUserIdsByStudentIds,
  findAllStudentUserIds,
  findUserIdsByInstallmentStatus,
  createAnnouncementWithRecipients,
  getAnnouncements,
  getAnnouncementById,
  countReadRecipients,
  getAnnouncementsForUser,
  getAnnouncementForUser,
  getAttachment,
  isRecipient,
  deleteAnnouncement,
};
