const crypto = require("crypto");
const prisma = require("../config/db");

/**
 * Find user by unique email address
 * @param {string} email
 * @returns {Promise<object|null>}
 */
async function findUserByEmail(email) {
  return await prisma.user.findUnique({
    where: { email },
  });
}

/**
 * Find student by unique student code
 * @param {string} studentCode
 * @returns {Promise<object|null>}
 */
async function findStudentByCode(studentCode) {
  return await prisma.student.findUnique({
    where: { studentCode },
  });
}

/**
 * Atomically create User and Student profile records
 * @param {object} params
 * @param {object} params.userData
 * @param {object} params.studentData
 * @param {object} [params.enrollmentData]
 * @param {object} [params.paymentData] plan and installments to bill for the enrollment (needs enrollmentData);
 *   `waiver` settles it with a zero-value scholarship payment, `updateCoursePrice` makes its total the course's fee
 * @returns {Promise<{user: object, student: object, enrollment: object|null, installmentCount: number}>}
 */
async function createStudentWithUser({ userData, studentData, enrollmentData, paymentData }) {
  return await prisma.$transaction(
    async (tx) => {
      const user = await tx.user.create({
        data: userData,
      });

      const student = await tx.student.create({
        data: {
          ...studentData,
          userId: user.userId,
        },
      });

      let enrollment = null;
      let effectiveBatchId = enrollmentData ? enrollmentData.batchId : null;

      // If individual enrollment with courseId, create an individual batch for that course
      if (!effectiveBatchId && enrollmentData && enrollmentData.courseId) {
        const courseIdNum = Number(enrollmentData.courseId);
        const batch = await tx.batch.create({
          data: {
            courseId: courseIdNum,
            batchName: `Individual - ${student.studentCode}`,
            startDate: enrollmentData.startDate ? new Date(enrollmentData.startDate) : new Date(),
            endDate: enrollmentData.endDate ? new Date(enrollmentData.endDate) : null,
            capacity: 1,
            accessStatus: "OPEN",
            status: "ACTIVE",
          },
        });
        effectiveBatchId = batch.batchId;
      }

      if (effectiveBatchId) {
        enrollment = await tx.enrollment.create({
          data: {
            studentId: student.studentId,
            batchId: Number(effectiveBatchId),
            accessStatus: enrollmentData?.accessStatus || "OPEN",
            status: enrollmentData?.status || "ACTIVE",
            ...(enrollmentData?.team && { team: enrollmentData.team }),
            ...(enrollmentData?.priceSnapshot || {}),
          },
          include: {
            batch: {
              include: {
                course: true,
              },
            },
          },
        });
      }

      // Saved with the enrollment, so a student is never left half registered
      let installmentCount = 0;
      if (enrollment && paymentData) {
        const planFields = {
          courseId: paymentData.courseId,
          planName: paymentData.planName,
          totalAmount: paymentData.totalAmount,
          numInstallments: paymentData.installments.length,
          status: "ACTIVE",
        };
        // The plan is only a label for a course fee split into N parts (each student's own
        // amounts and dates live on the installments), so identical plans are shared
        const plan =
          (await tx.paymentPlan.findFirst({ where: planFields, orderBy: { planId: "asc" } })) ||
          (await tx.paymentPlan.create({ data: planFields }));

        // A scholarship owes nothing: the installment is settled by a zero-value waiver payment
        const waiver = paymentData.waiver
          ? await tx.payment.create({
              data: {
                enrollmentId: enrollment.enrollmentId,
                amount: 0,
                paymentMethod: "SCHOLARSHIP_WAIVER",
                transactionRef: `FREE-WAIVER-${crypto.randomBytes(6).toString("hex").toUpperCase()}`,
                status: "SUCCESS",
                paidAt: new Date(),
              },
            })
          : null;

        const created = await tx.paymentInstallment.createMany({
          data: paymentData.installments.map((installment) => ({
            enrollmentId: enrollment.enrollmentId,
            planId: plan.planId,
            installmentNo: installment.installmentNo,
            dueDate: installment.dueDate,
            amountDue: installment.amountDue,
            status: waiver ? "PAID" : "UNPAID",
            paymentId: waiver ? waiver.paymentId : null,
          })),
        });
        installmentCount = created.count;

        // "Apply to all future individual students": the entered amount becomes the course's fee
        if (paymentData.updateCoursePrice && paymentData.totalAmount > 0) {
          await tx.course.update({
            where: { courseId: paymentData.courseId },
            data: { price: paymentData.totalAmount },
          });
        }
      }

      return { user, student, enrollment, installmentCount };
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

/**
 * Find paginated list of students with filter and search criteria
 * @param {object} params
 * @param {object} params.where
 * @param {number} params.skip
 * @param {number} params.take
 * @param {object} params.orderBy
 * @returns {Promise<Array<object>>}
 */
async function findStudents({ where = {}, skip = 0, take = 10, orderBy = { user: { createdAt: "desc" } } }) {
  return await prisma.student.findMany({
    where,
    skip,
    take,
    orderBy,
    include: {
      user: {
        select: {
          userId: true,
          fullName: true,
          email: true,
          phone: true,
          role: true,
          profileImage: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
      },
      enrollments: {
        select: {
          enrollmentId: true,
          batchId: true,
          accessStatus: true,
          status: true,
          enrolledAt: true,
          batch: {
            select: {
              batchId: true,
              batchName: true,
              startDate: true,
              endDate: true,
              courseId: true,
              course: {
                select: {
                  courseId: true,
                  courseName: true,
                  description: true,
                  price: true,
                  durationWeeks: true,
                  currencyCode: true,
                  status: true,
                },
              },
            },
          },
          payments: {
            select: {
              paymentId: true,
              amount: true,
              paymentMethod: true,
              transactionRef: true,
              status: true,
              paidAt: true,
            },
            orderBy: { paidAt: "desc" },
          },
          paymentInstallments: {
            select: {
              installmentId: true,
              installmentNo: true,
              dueDate: true,
              amountDue: true,
              status: true,
              paymentId: true,
              originalDueDate: true,
              extendedAt: true,
              plan: {
                select: {
                  planId: true,
                  planName: true,
                  totalAmount: true,
                  numInstallments: true,
                },
              },
            },
            orderBy: { installmentNo: "asc" },
          },
        },
      },
    },
  });
}

/**
 * Count total students matching criteria
 * @param {object} params
 * @param {object} params.where
 * @returns {Promise<number>}
 */
async function countStudents({ where = {} }) {
  return await prisma.student.count({
    where,
  });
}

/**
 * Find single student by studentId with full details
 * @param {number} studentId
 * @returns {Promise<object|null>}
 */
async function findStudentById(studentId) {
  return await prisma.student.findUnique({
    where: { studentId },
    include: {
      user: {
        select: {
          userId: true,
          fullName: true,
          email: true,
          phone: true,
          role: true,
          profileImage: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
      },
      enrollments: {
        select: {
          enrollmentId: true,
          batchId: true,
          accessStatus: true,
          status: true,
          enrolledAt: true,
          team: true,
          // Price snapshot, so the fee shown is what this student owes (offer price included)
          listPrice: true,
          offerPrice: true,
          priceLockedAt: true,
          courseOffer: { select: { offerId: true, label: true, startsAt: true, endsAt: true, cancelledAt: true } },
          batch: {
            select: {
              batchId: true,
              batchName: true,
              startDate: true,
              endDate: true,
              capacity: true,
              accessStatus: true,
              status: true,
              courseId: true,
              course: {
                select: {
                  courseId: true,
                  courseName: true,
                  description: true,
                  price: true,
                  durationWeeks: true,
                  currencyCode: true,
                  status: true,
                },
              },
            },
          },
          payments: {
            select: {
              paymentId: true,
              amount: true,
              paymentMethod: true,
              transactionRef: true,
              status: true,
              paidAt: true,
            },
            orderBy: { paidAt: "desc" },
          },
          paymentInstallments: {
            select: {
              installmentId: true,
              installmentNo: true,
              dueDate: true,
              amountDue: true,
              status: true,
              paymentId: true,
              originalDueDate: true,
              extendedAt: true,
              extensionNote: true,
              plan: {
                select: {
                  planId: true,
                  planName: true,
                  totalAmount: true,
                  numInstallments: true,
                },
              },
            },
            orderBy: { installmentNo: "asc" },
          },
        },
      },
      examEligibilities: {
        select: {
          eligibilityId: true,
          examId: true,
          isEligible: true,
          method: true,
          updatedAt: true,
          exam: {
            select: {
              examId: true,
              title: true,
              examType: true,
              passMarks: true,
              totalMarks: true,
            },
          },
        },
      },
    },
  });
}

/**
 * Atomically update User and Student profile records
 * @param {object} params
 * @param {number} params.studentId
 * @param {number} params.userId
 * @param {object} params.userData
 * @param {object} params.studentData
 * @returns {Promise<object>}
 */
async function updateStudent({ studentId, userId, userData, studentData }) {
  return await prisma.$transaction(
    async (tx) => {
      if (userData && Object.keys(userData).length > 0) {
        await tx.user.update({
          where: { userId },
          data: userData,
        });

        if (userData.status === "INACTIVE") {
          await tx.enrollment.updateMany({
            where: { studentId },
            data: { accessStatus: "CLOSED", status: "SUSPENDED" },
          });
        } else if (userData.status === "ACTIVE") {
          await tx.enrollment.updateMany({
            where: { studentId },
            data: { accessStatus: "OPEN", status: "ACTIVE" },
          });
        }
      }

      if (studentData && Object.keys(studentData).length > 0) {
        await tx.student.update({
          where: { studentId },
          data: studentData,
        });
      }

      return await tx.student.findUnique({
        where: { studentId },
        include: {
          user: {
            select: {
              userId: true,
              fullName: true,
              email: true,
              phone: true,
              role: true,
              profileImage: true,
              status: true,
              createdAt: true,
              updatedAt: true,
            },
          },
          enrollments: {
            select: {
              enrollmentId: true,
              batchId: true,
              accessStatus: true,
              status: true,
              enrolledAt: true,
              batch: {
                select: {
                  batchId: true,
                  batchName: true,
                  courseId: true,
                  course: {
                    select: {
                      courseId: true,
                      courseName: true,
                    },
                  },
                },
              },
            },
          },
        },
      });
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

/**
 * Atomically delete student record and linked user account
 * @param {number} studentId
 * @param {number} userId
 * @returns {Promise<object>}
 */
async function deleteStudentById(studentId, userId) {
  return await prisma.$transaction(
    async (tx) => {
      const deletedStudent = await tx.student.delete({
        where: { studentId },
      });

      if (userId) {
        await tx.user.delete({
          where: { userId },
        });
      }

      return deletedStudent;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

/**
 * Atomically delete multiple student records and their linked user accounts
 * @param {number[]} studentIds
 * @returns {Promise<{count: number, deletedIds: number[]}>}
 */
async function bulkDeleteStudents(studentIds) {
  return await prisma.$transaction(
    async (tx) => {
      const students = await tx.student.findMany({
        where: { studentId: { in: studentIds } },
        select: { studentId: true, userId: true },
      });

      const foundStudentIds = students.map((s) => s.studentId);
      const userIds = students.map((s) => s.userId).filter(Boolean);

      if (foundStudentIds.length === 0) {
        return { count: 0, deletedIds: [] };
      }

      await tx.student.deleteMany({
        where: { studentId: { in: foundStudentIds } },
      });

      if (userIds.length > 0) {
        await tx.user.deleteMany({
          where: { userId: { in: userIds } },
        });
      }

      return {
        count: foundStudentIds.length,
        deletedIds: foundStudentIds,
      };
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

/**
 * Atomically update account status for multiple students
 * @param {number[]} studentIds
 * @param {string} status
 * @returns {Promise<{count: number, updatedIds: number[], status: string}>}
 */
async function bulkUpdateStudentStatus(studentIds, status) {
  return await prisma.$transaction(
    async (tx) => {
      const students = await tx.student.findMany({
        where: { studentId: { in: studentIds } },
        select: { studentId: true, userId: true },
      });

      const userIds = students.map((s) => s.userId).filter(Boolean);
      const foundStudentIds = students.map((s) => s.studentId);

      if (userIds.length > 0) {
        await tx.user.updateMany({
          where: { userId: { in: userIds } },
          data: { status },
        });
      }

      return {
        count: foundStudentIds.length,
        updatedIds: foundStudentIds,
        status,
      };
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

/**
 * Find batch by batchId including course details and enrollment count
 * @param {number} batchId
 * @returns {Promise<object|null>}
 */
async function findBatchById(batchId) {
  return await prisma.batch.findUnique({
    where: { batchId },
    include: {
      course: {
        select: {
          courseId: true,
          courseName: true,
          price: true,
          status: true,
        },
      },
      _count: {
        select: {
          enrollments: true,
        },
      },
    },
  });
}

/**
 * Count enrollments for a specific batch with optional status filter
 * @param {number} batchId
 * @param {string|Array<string>} [statusFilter]
 * @returns {Promise<number>}
 */
async function countBatchEnrollments(batchId, statusFilter = null) {
  const where = { batchId };
  if (statusFilter) {
    where.status = typeof statusFilter === "string" ? statusFilter : { in: statusFilter };
  }
  return await prisma.enrollment.count({ where });
}

/**
 * Find existing enrollment by studentId and batchId
 * @param {number} studentId
 * @param {number} batchId
 * @returns {Promise<object|null>}
 */
async function findEnrollment(studentId, batchId) {
  return await prisma.enrollment.findUnique({
    where: {
      studentId_batchId: {
        studentId,
        batchId,
      },
    },
    include: {
      student: {
        select: {
          studentId: true,
          studentCode: true,
          user: {
            select: {
              userId: true,
              fullName: true,
              email: true,
              phone: true,
              status: true,
            },
          },
        },
      },
      batch: {
        select: {
          batchId: true,
          batchName: true,
          startDate: true,
          endDate: true,
          capacity: true,
          accessStatus: true,
          status: true,
          courseId: true,
          course: {
            select: {
              courseId: true,
              courseName: true,
              durationWeeks: true,
              status: true,
            },
          },
        },
      },
    },
  });
}

/**
 * Create a new student enrollment into a batch
 * @param {object} params
 * @param {number} params.studentId
 * @param {number} params.batchId
 * @param {string} [params.accessStatus]
 * @param {string} [params.status]
 * @returns {Promise<object>}
 */
async function createEnrollment({ studentId, batchId, accessStatus = "OPEN", status = "ACTIVE", team, priceSnapshot }) {
  return await prisma.enrollment.create({
    data: {
      studentId,
      batchId,
      accessStatus,
      status,
      ...(team && { team }),
      ...(priceSnapshot || {}),
    },
    include: {
      student: {
        select: {
          studentId: true,
          studentCode: true,
          user: {
            select: {
              userId: true,
              fullName: true,
              email: true,
              phone: true,
              status: true,
            },
          },
        },
      },
      batch: {
        select: {
          batchId: true,
          batchName: true,
          startDate: true,
          endDate: true,
          capacity: true,
          accessStatus: true,
          status: true,
          courseId: true,
          course: {
            select: {
              courseId: true,
              courseName: true,
              durationWeeks: true,
              status: true,
            },
          },
        },
      },
    },
  });
}

/**
 * Find multiple students by array of studentIds
 * @param {Array<number>} studentIds
 * @returns {Promise<Array<object>>}
 */
async function findStudentsByIds(studentIds) {
  return await prisma.student.findMany({
    where: {
      studentId: { in: studentIds },
    },
    include: {
      user: {
        select: {
          userId: true,
          fullName: true,
          email: true,
          status: true,
        },
      },
    },
  });
}

/**
 * Atomically create multiple enrollments in a single transaction
 * @param {object} params
 * @param {Array<object>} params.enrollmentsData
 * @returns {Promise<Array<object>>}
 */
async function createBulkEnrollments({ enrollmentsData }) {
  return await prisma.$transaction(
    async (tx) => {
      const createdList = await Promise.all(
        enrollmentsData.map((item) =>
          tx.enrollment.create({
            data: item,
            include: {
              student: {
                select: {
                  studentId: true,
                  studentCode: true,
                  user: {
                    select: {
                      userId: true,
                      fullName: true,
                      email: true,
                    },
                  },
                },
              },
            },
          })
        )
      );
      return createdList;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

/**
 * Find all batch enrollments for a specific student
 * @param {number} studentId
 * @returns {Promise<Array<object>>}
 */
async function findStudentEnrollments(studentId) {
  return await prisma.enrollment.findMany({
    where: { studentId },
    orderBy: { enrolledAt: "desc" },
    include: {
      batch: {
        select: {
          batchId: true,
          batchName: true,
          startDate: true,
          endDate: true,
          capacity: true,
          accessStatus: true,
          status: true,
          courseId: true,
          course: {
            select: {
              courseId: true,
              courseName: true,
              description: true,
              durationWeeks: true,
              status: true,
            },
          },
        },
      },
    },
  });
}

/**
 * Update an existing student batch enrollment (accessStatus, status)
 * @param {number} studentId
 * @param {number} batchId
 * @param {object} updateData
 * @returns {Promise<object>}
 */
async function updateEnrollment(studentId, batchId, updateData) {
  return await prisma.enrollment.update({
    where: {
      studentId_batchId: {
        studentId,
        batchId,
      },
    },
    data: updateData,
    include: {
      student: {
        select: {
          studentId: true,
          studentCode: true,
          user: {
            select: {
              userId: true,
              fullName: true,
              email: true,
              phone: true,
              status: true,
            },
          },
        },
      },
      batch: {
        select: {
          batchId: true,
          batchName: true,
          startDate: true,
          endDate: true,
          capacity: true,
          accessStatus: true,
          status: true,
          courseId: true,
          course: {
            select: {
              courseId: true,
              courseName: true,
              durationWeeks: true,
              status: true,
            },
          },
        },
      },
    },
  });
}

/**
 * Delete an enrollment record
 * @param {number} studentId
 * @param {number} batchId
 * @returns {Promise<object>}
 */
async function deleteEnrollment(studentId, batchId) {
  return await prisma.enrollment.delete({
    where: {
      studentId_batchId: {
        studentId,
        batchId,
      },
    },
  });
}

/**
 * Transfer student enrollment from one batch to another
 * @param {object} params
 * @param {number} params.studentId
 * @param {number} params.fromBatchId
 * @param {number} params.toBatchId
 * @returns {Promise<object>}
 */
async function transferStudentBatch({ studentId, fromBatchId, toBatchId }) {
  return await prisma.enrollment.update({
    where: {
      studentId_batchId: {
        studentId,
        batchId: fromBatchId,
      },
    },
    data: {
      batchId: toBatchId,
    },
    include: {
      student: {
        select: {
          studentId: true,
          studentCode: true,
          user: {
            select: {
              userId: true,
              fullName: true,
              email: true,
              phone: true,
              status: true,
            },
          },
        },
      },
      batch: {
        select: {
          batchId: true,
          batchName: true,
          startDate: true,
          endDate: true,
          capacity: true,
          accessStatus: true,
          status: true,
          courseId: true,
          course: {
            select: {
              courseId: true,
              courseName: true,
              durationWeeks: true,
              status: true,
            },
          },
        },
      },
    },
  });
}

/**
 * Fetch all comprehensive dashboard data for a student
 * @param {number} studentId
 * @param {number} userId
 * @returns {Promise<object>}
 */
async function getStudentDashboardData(studentId, userId) {
  // 1. Fetch Student Profile with User
  const student = await prisma.student.findUnique({
    where: { studentId },
    include: {
      user: {
        select: {
          userId: true,
          fullName: true,
          email: true,
          phone: true,
          role: true,
          profileImage: true,
          status: true,
          createdAt: true,
        },
      },
      enrollments: {
        where: {
          status: { in: ["ACTIVE", "COMPLETED"] },
        },
        include: {
          batch: {
            include: {
              course: {
                include: {
                  modules: {
                    where: { status: "ACTIVE" },
                    orderBy: { moduleOrder: "asc" },
                  },
                },
              },
              // Recordings only.
              //
              // lecture_materials holds both recordings (VIDEO) and course
              // materials (PDF/DOCUMENT/IMAGE/TEXT). The dashboard uses these
              // rows for course progress and "Continue Learning", both of which
              // are driven by MaterialProgress written by the recordings
              // player. Without this filter a PDF could be offered as the next
              // item and link to the video player, which rejects it, while also
              // inflating totalMaterials so progress could never reach 100%.
              // Course materials are served by /api/students/materials instead.
              lectureMaterials: {
                where: { status: "ACTIVE", visibility: "VISIBLE", materialType: "VIDEO" },
                orderBy: { uploadedAt: "desc" },
              },
            },
          },
          payments: {
            orderBy: { paidAt: "desc" },
          },
          paymentInstallments: {
            include: {
              plan: true,
            },
            orderBy: { installmentNo: "asc" },
          },
          // Offer window, to work out what the student owes (see coursePrice.service)
          courseOffer: { select: { startsAt: true, endsAt: true, cancelledAt: true } },
        },
        orderBy: { enrolledAt: "desc" },
      },
      progress: {
        include: {
          module: true,
        },
        orderBy: { lastAccessed: "desc" },
      },
      materialProgress: {
        include: {
          material: {
            include: {
              module: true,
            },
          },
        },
        orderBy: { updatedAt: "desc" },
      },
    },
  });

  if (!student) return null;

  const enrolledBatchIds = student.enrollments.map((e) => e.batchId);

  // 2. Fetch Assignments for enrolled batches
  const assignments = enrolledBatchIds.length > 0
    ? await prisma.assignment.findMany({
        where: {
          batchId: { in: enrolledBatchIds },
          status: "ACTIVE",
        },
        include: {
          batch: {
            select: {
              batchId: true,
              batchName: true,
              course: {
                select: {
                  courseId: true,
                  courseName: true,
                },
              },
            },
          },
          module: {
            select: {
              moduleId: true,
              moduleName: true,
            },
          },
          submissions: {
            where: { studentId },
          },
        },
        orderBy: { deadlineAt: "asc" },
      })
    : [];

  // 3. Fetch Exams for enrolled batches
  const exams = enrolledBatchIds.length > 0
    ? await prisma.exam.findMany({
        where: {
          batchId: { in: enrolledBatchIds },
          status: "PUBLISHED",
        },
        include: {
          batch: {
            select: {
              batchId: true,
              batchName: true,
              course: {
                select: {
                  courseId: true,
                  courseName: true,
                },
              },
            },
          },
          module: {
            select: {
              moduleId: true,
              moduleName: true,
            },
          },
          examEligibilities: {
            where: { studentId },
          },
          examAttempts: {
            where: { studentId },
          },
        },
        orderBy: { startAt: "asc" },
      })
    : [];

  // 4. Fetch Attendance for enrolled batches
  const attendanceSessions = enrolledBatchIds.length > 0
    ? await prisma.attendanceSession.findMany({
        where: {
          batchId: { in: enrolledBatchIds },
        },
        include: {
          attendanceRecords: {
            where: { studentId },
          },
        },
        orderBy: { sessionDate: "desc" },
      })
    : [];

  // 5. Fetch Notifications for the user
  const notifications = await prisma.notificationRecipient.findMany({
    where: { userId },
    include: {
      notification: true,
    },
    orderBy: {
      notification: { createdAt: "desc" },
    },
    take: 10,
  });

  const unreadNotificationCount = await prisma.notificationRecipient.count({
    where: {
      userId,
      isRead: false,
    },
  });

  // 6. Fetch Exam Attempts & Assignment Submissions for Results
  const examAttempts = await prisma.examAttempt.findMany({
    where: {
      studentId,
      status: { in: ["SUBMITTED", "GRADED"] },
    },
    include: {
      exam: {
        include: {
          batch: {
            include: {
              course: true,
            },
          },
        },
      },
    },
    orderBy: { submittedAt: "desc" },
    take: 5,
  });

  const assignmentSubmissions = await prisma.assignmentSubmission.findMany({
    where: {
      studentId,
      status: { in: ["SUBMITTED", "GRADED"] },
    },
    include: {
      assignment: {
        include: {
          batch: {
            include: {
              course: true,
            },
          },
        },
      },
    },
    orderBy: { submittedAt: "desc" },
    take: 5,
  });

  return {
    student,
    assignments,
    exams,
    attendanceSessions,
    notifications,
    unreadNotificationCount,
    examAttempts,
    assignmentSubmissions,
  };
}

/**
 * Mark single notification recipient record as read
 * @param {number} userId
 * @param {number} notificationId
 * @returns {Promise<object>}
 */
async function markNotificationAsRead(userId, notificationId) {
  return await prisma.notificationRecipient.updateMany({
    where: {
      userId,
      notificationId: Number(notificationId),
    },
    data: {
      isRead: true,
      readAt: new Date(),
    },
  });
}

/**
 * Mark all notification recipient records as read for a user
 * @param {number} userId
 * @returns {Promise<object>}
 */
async function markAllNotificationsAsRead(userId) {
  return await prisma.notificationRecipient.updateMany({
    where: {
      userId,
      isRead: false,
    },
    data: {
      isRead: true,
      readAt: new Date(),
    },
  });
}

module.exports = {
  findUserByEmail,
  findStudentByCode,
  createStudentWithUser,
  findStudents,
  countStudents,
  findStudentById,
  updateStudent,
  deleteStudentById,
  bulkDeleteStudents,
  bulkUpdateStudentStatus,
  findBatchById,
  countBatchEnrollments,
  findEnrollment,
  createEnrollment,
  findStudentsByIds,
  createBulkEnrollments,
  findStudentEnrollments,
  updateEnrollment,
  deleteEnrollment,
  transferStudentBatch,
  getStudentDashboardData,
  markNotificationAsRead,
  markAllNotificationsAsRead,
};



