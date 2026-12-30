const prisma = require("../config/db");
const unpaidRegistrationRepository = require("./unpaidRegistration.repository");

class AdminRepository {
  /**
   * Get KPI and platform-wide summary counts, with period-specific breakdown
   */
  async getSummaryMetrics(startDate, endDate) {
    const now = new Date();
    const periodFilter = startDate && endDate ? { gte: startDate, lte: endDate } : null;

    const [
      totalStudents,
      activeStudents,
      periodStudents,
      totalCourses,
      activeCourses,
      totalBatches,
      activeBatches,
      totalEnrollments,
      activeEnrollments,
      periodEnrollments,
      materialsCount,
      examsCount,
      assignmentsCount,
      pendingGradingCount,
      successfulPayments,
      periodPayments,
      allInstallments
    ] = await Promise.all([
      prisma.student.count(),
      prisma.student.count({
        where: {
          user: { status: "ACTIVE" }
        }
      }),
      periodFilter
        ? prisma.student.count({
            where: {
              user: { createdAt: periodFilter }
            }
          })
        : prisma.student.count(),
      prisma.course.count(),
      prisma.course.count({ where: { status: "ACTIVE" } }),
      prisma.batch.count(),
      prisma.batch.count({ where: { status: "ACTIVE" } }),
      prisma.enrollment.count(),
      prisma.enrollment.count({ where: { status: "ACTIVE" } }),
      periodFilter
        ? prisma.enrollment.count({
            where: {
              enrolledAt: periodFilter
            }
          })
        : prisma.enrollment.count(),
      prisma.lectureMaterial.count({ where: { status: "ACTIVE" } }),
      prisma.exam.count({ where: { status: { in: ["PUBLISHED", "COMPLETED"] } } }),
      prisma.assignment.count({ where: { status: "ACTIVE" } }),
      prisma.assignmentSubmission.count({ where: { status: "SUBMITTED" } }),
      prisma.payment.findMany({
        where: { status: "SUCCESS" },
        select: { amount: true }
      }),
      periodFilter
        ? prisma.payment.findMany({
            where: {
              status: "SUCCESS",
              paidAt: periodFilter
            },
            select: { amount: true }
          })
        : null,
      prisma.paymentInstallment.findMany({
        select: {
          amountDue: true,
          status: true,
          dueDate: true
        }
      })
    ]);

    // Calculate total revenue
    const totalRevenue = successfulPayments.reduce(
      (sum, p) => sum + parseFloat(p.amount || 0),
      0
    );

    // Calculate period revenue
    const periodRevenue = periodPayments
      ? periodPayments.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0)
      : totalRevenue;

    const periodPaymentsCount = periodPayments ? periodPayments.length : successfulPayments.length;

    // Calculate pending & overdue installments
    let pendingPayments = 0;
    let overduePayments = 0;
    let overdueInstallmentsCount = 0;
    let pendingInstallmentsCount = 0;

    for (const inst of allInstallments) {
      const amount = parseFloat(inst.amountDue || 0);
      const isOverdue =
        inst.status === "OVERDUE" ||
        (inst.status === "UNPAID" && new Date(inst.dueDate) < now);

      if (inst.status === "PAID") {
        continue;
      }

      if (isOverdue) {
        overduePayments += amount;
        overdueInstallmentsCount += 1;
      } else {
        pendingPayments += amount;
        pendingInstallmentsCount += 1;
      }
    }

    return {
      totalStudents,
      activeStudents,
      periodStudents,
      totalCourses,
      activeCourses,
      totalBatches,
      activeBatches,
      totalEnrollments,
      activeEnrollments,
      periodEnrollments,
      totalRevenue,
      periodRevenue,
      periodPaymentsCount,
      pendingPayments,
      overduePayments,
      overdueInstallmentsCount,
      pendingInstallmentsCount,
      totalMaterials: materialsCount,
      totalExams: examsCount,
      totalAssignments: assignmentsCount,
      pendingGradingCount
    };
  }

  /**
   * Get revenue over time filtered by time range
   */
  async getRevenueData(startDate, endDate) {
    return prisma.payment.findMany({
      where: {
        status: "SUCCESS",
        paidAt: {
          gte: startDate,
          lte: endDate
        }
      },
      select: {
        paymentId: true,
        amount: true,
        paidAt: true,
        enrollment: {
          select: {
            batch: {
              select: {
                courseId: true,
                course: { select: { courseName: true } }
              }
            }
          }
        }
      },
      orderBy: { paidAt: "asc" }
    });
  }

  /**
   * Get all installments to compute status breakdown
   */
  async getAllInstallments() {
    return prisma.paymentInstallment.findMany({
      select: {
        installmentId: true,
        amountDue: true,
        status: true,
        dueDate: true
      }
    });
  }

  /**
   * Get revenue grouped by course
   */
  async getRevenueByCourse() {
    const courses = await prisma.course.findMany({
      select: {
        courseId: true,
        courseName: true,
        price: true,
        batches: {
          select: {
            batchId: true,
            enrollments: {
              select: {
                enrollmentId: true,
                payments: {
                  where: { status: "SUCCESS" },
                  select: { amount: true }
                }
              }
            }
          }
        }
      }
    });

    return courses.map((course) => {
      let totalCourseRevenue = 0;
      let totalStudents = 0;

      for (const batch of course.batches) {
        totalStudents += batch.enrollments.length;
        for (const enr of batch.enrollments) {
          for (const payment of enr.payments) {
            totalCourseRevenue += parseFloat(payment.amount || 0);
          }
        }
      }

      return {
        courseId: course.courseId,
        courseName: course.courseName,
        price: parseFloat(course.price || 0),
        studentCount: totalStudents,
        revenue: totalCourseRevenue
      };
    });
  }

  /**
   * Get recent successful/recorded payments
   */
  async getRecentPayments(limit = 8) {
    return prisma.payment.findMany({
      take: limit,
      orderBy: { paidAt: "desc" },
      include: {
        enrollment: {
          include: {
            student: {
              include: {
                user: {
                  select: {
                    fullName: true,
                    email: true,
                    profileImage: true
                  }
                }
              }
            },
            batch: {
              include: {
                course: {
                  select: {
                    courseId: true,
                    courseName: true
                  }
                }
              }
            }
          }
        }
      }
    });
  }

  /**
   * Get overdue and upcoming installment alerts
   */
  async getPaymentAlerts(limit = 10) {
    const now = new Date();
    const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    const [overdueInstallments, dueSoonInstallments] = await Promise.all([
      prisma.paymentInstallment.findMany({
        where: {
          OR: [
            { status: "OVERDUE" },
            {
              status: "UNPAID",
              dueDate: { lt: now }
            }
          ]
        },
        take: limit,
        orderBy: { dueDate: "asc" },
        include: {
          enrollment: {
            include: {
              student: {
                include: {
                  user: {
                    select: {
                      fullName: true,
                      email: true,
                      phone: true
                    }
                  }
                }
              },
              batch: {
                include: {
                  course: { select: { courseName: true } }
                }
              }
            }
          }
        }
      }),
      prisma.paymentInstallment.findMany({
        where: {
          status: "UNPAID",
          dueDate: {
            gte: now,
            lte: sevenDaysFromNow
          }
        },
        take: limit,
        orderBy: { dueDate: "asc" },
        include: {
          enrollment: {
            include: {
              student: {
                include: {
                  user: {
                    select: {
                      fullName: true,
                      email: true,
                      phone: true
                    }
                  }
                }
              },
              batch: {
                include: {
                  course: { select: { courseName: true } }
                }
              }
            }
          }
        }
      })
    ]);

    return { overdueInstallments, dueSoonInstallments };
  }

  /**
   * Get courses with real enrollment numbers, active batches, and revenue
   */
  async getTrendingCourses(limit = 6) {
    const courses = await prisma.course.findMany({
      select: {
        courseId: true,
        courseName: true,
        price: true,
        durationWeeks: true,
        status: true,
        createdAt: true,
        batches: {
          select: {
            batchId: true,
            status: true,
            enrollments: {
              select: {
                enrollmentId: true,
                status: true,
                payments: {
                  where: { status: "SUCCESS" },
                  select: { amount: true }
                }
              }
            }
          }
        }
      }
    });

    const formatted = courses.map((c) => {
      let totalEnrollments = 0;
      let activeEnrollments = 0;
      let totalRevenue = 0;
      let activeBatchesCount = 0;

      for (const b of c.batches) {
        if (b.status === "ACTIVE") activeBatchesCount += 1;
        totalEnrollments += b.enrollments.length;
        for (const e of b.enrollments) {
          if (e.status === "ACTIVE") activeEnrollments += 1;
          for (const p of e.payments) {
            totalRevenue += parseFloat(p.amount || 0);
          }
        }
      }

      return {
        courseId: c.courseId,
        courseName: c.courseName,
        price: parseFloat(c.price || 0),
        durationWeeks: c.durationWeeks,
        status: c.status,
        totalEnrollments,
        activeEnrollments,
        activeBatchesCount,
        totalRevenue
      };
    });

    // Sort by total enrollments desc, then revenue desc
    formatted.sort((a, b) => b.totalEnrollments - a.totalEnrollments || b.totalRevenue - a.totalRevenue);

    return formatted.slice(0, limit);
  }

  /**
   * Get active batches with student counts and capacity status
   */
  async getBatchOverview() {
    const batches = await prisma.batch.findMany({
      where: { status: "ACTIVE" },
      include: {
        course: {
          select: {
            courseId: true,
            courseName: true
          }
        },
        _count: {
          select: {
            enrollments: {
              where: { status: { in: ["ACTIVE", "SUSPENDED"] } }
            }
          }
        }
      },
      orderBy: { startDate: "asc" }
    });

    const now = new Date();
    const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    return batches.map((b) => {
      const enrolledCount = b._count.enrollments;
      const capacity = b.capacity || 1;
      const capacityPct = Math.min(100, Math.round((enrolledCount / capacity) * 100));
      const isNearlyFull = capacityPct >= 85;
      const isStartingSoon =
        b.startDate &&
        new Date(b.startDate) >= now &&
        new Date(b.startDate) <= sevenDaysFromNow;

      return {
        batchId: b.batchId,
        batchName: b.batchName,
        batchType: b.batchType,
        courseId: b.course.courseId,
        courseName: b.course.courseName,
        enrolledCount,
        capacity: b.capacity,
        capacityPct,
        isNearlyFull,
        isStartingSoon: !!isStartingSoon,
        startDate: b.startDate,
        endDate: b.endDate,
        accessStatus: b.accessStatus,
        status: b.status
      };
    });
  }

  /**
   * Get upcoming scheduled events (exams, assignments, batch starts, payment deadlines)
   */
  async getUpcomingEvents(limit = 10) {
    const now = new Date();
    const futureDate = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000); // 60 days window

    const [upcomingExams, upcomingAssignments, upcomingBatches, upcomingInstallments] =
      await Promise.all([
        prisma.exam.findMany({
          where: {
            status: "PUBLISHED",
            startAt: { gte: now }
          },
          take: 6,
          orderBy: { startAt: "asc" },
          include: {
            batch: {
              include: {
                course: { select: { courseName: true } }
              }
            },
            module: { select: { moduleName: true } }
          }
        }),
        prisma.assignment.findMany({
          where: {
            status: "ACTIVE",
            deadlineAt: { gte: now }
          },
          take: 6,
          orderBy: { deadlineAt: "asc" },
          include: {
            batch: {
              include: {
                course: { select: { courseName: true } }
              }
            },
            module: { select: { moduleName: true } }
          }
        }),
        prisma.batch.findMany({
          where: {
            status: "ACTIVE",
            startDate: { gte: now, lte: futureDate }
          },
          take: 4,
          orderBy: { startDate: "asc" },
          include: {
            course: { select: { courseName: true } }
          }
        }),
        prisma.paymentInstallment.findMany({
          where: {
            status: "UNPAID",
            dueDate: { gte: now, lte: futureDate }
          },
          take: 6,
          orderBy: { dueDate: "asc" },
          include: {
            enrollment: {
              include: {
                student: {
                  include: {
                    user: { select: { fullName: true } }
                  }
                },
                batch: {
                  include: {
                    course: { select: { courseName: true } }
                  }
                }
              }
            }
          }
        })
      ]);

    const events = [];

    // Map Exams
    for (const exam of upcomingExams) {
      events.push({
        id: `exam-${exam.examId}`,
        type: "EXAM",
        title: exam.title,
        courseName: exam.batch?.course?.courseName || "General Exam",
        batchName: exam.batch?.batchName,
        date: exam.startAt,
        endDate: exam.endAt,
        badgeText: exam.examType,
        details: {
          durationMins: exam.durationMins,
          totalMarks: exam.totalMarks
        }
      });
    }

    // Map Assignments
    for (const assign of upcomingAssignments) {
      events.push({
        id: `assign-${assign.assignmentId}`,
        type: "ASSIGNMENT",
        title: assign.title,
        courseName: assign.batch?.course?.courseName || "General Assignment",
        batchName: assign.batch?.batchName,
        date: assign.deadlineAt,
        badgeText: "Assignment Due",
        details: {
          totalMarks: assign.totalMarks
        }
      });
    }

    // Map Batches
    for (const batch of upcomingBatches) {
      events.push({
        id: `batch-${batch.batchId}`,
        type: "BATCH_START",
        title: `${batch.batchName} Commences`,
        courseName: batch.course?.courseName || "Course Batch",
        batchName: batch.batchName,
        date: batch.startDate,
        badgeText: "Batch Start",
        details: {
          capacity: batch.capacity
        }
      });
    }

    // Map Installments
    for (const inst of upcomingInstallments) {
      events.push({
        id: `inst-${inst.installmentId}`,
        type: "PAYMENT_DUE",
        title: `Installment #${inst.installmentNo} Due`,
        courseName: inst.enrollment?.batch?.course?.courseName || "Course Fee",
        studentName: inst.enrollment?.student?.user?.fullName || "Student",
        date: inst.dueDate,
        badgeText: `Rs. ${parseFloat(inst.amountDue || 0).toLocaleString()}`,
        details: {
          amountDue: parseFloat(inst.amountDue || 0)
        }
      });
    }

    // Sort all events by date ascending
    events.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    return events.slice(0, limit);
  }

  /**
   * Aggregate real system activity feed from across database entities
   */
  async getRecentSystemActivities(limit = 15) {
    const [
      recentUsers,
      recentEnrollments,
      recentPayments,
      recentMaterials,
      recentExams,
      recentSubmissions,
      recentAttempts
    ] = await Promise.all([
      prisma.user.findMany({
        take: 6,
        orderBy: { createdAt: "desc" },
        select: {
          userId: true,
          fullName: true,
          role: true,
          createdAt: true
        }
      }),
      prisma.enrollment.findMany({
        take: 6,
        orderBy: { enrolledAt: "desc" },
        include: {
          student: {
            include: {
              user: { select: { fullName: true } }
            }
          },
          batch: {
            include: {
              course: { select: { courseName: true } }
            }
          }
        }
      }),
      prisma.payment.findMany({
        take: 6,
        orderBy: { paidAt: "desc" },
        include: {
          enrollment: {
            include: {
              student: {
                include: {
                  user: { select: { fullName: true } }
                }
              },
              batch: {
                include: {
                  course: { select: { courseName: true } }
                }
              }
            }
          }
        }
      }),
      prisma.lectureMaterial.findMany({
        take: 5,
        orderBy: { uploadedAt: "desc" },
        include: {
          batch: {
            include: {
              course: { select: { courseName: true } }
            }
          },
          uploader: { select: { fullName: true } }
        }
      }),
      prisma.exam.findMany({
        take: 4,
        orderBy: { startAt: "desc" },
        include: {
          batch: {
            include: {
              course: { select: { courseName: true } }
            }
          }
        }
      }),
      prisma.assignmentSubmission.findMany({
        take: 5,
        orderBy: { submittedAt: "desc" },
        include: {
          student: {
            include: {
              user: { select: { fullName: true } }
            }
          },
          assignment: { select: { title: true } }
        }
      }),
      prisma.examAttempt.findMany({
        take: 5,
        orderBy: { startedAt: "desc" },
        include: {
          student: {
            include: {
              user: { select: { fullName: true } }
            }
          },
          exam: { select: { title: true } }
        }
      })
    ]);

    const activities = [];

    // User Registrations
    for (const u of recentUsers) {
      activities.push({
        id: `user-${u.userId}`,
        activityType: "USER_REGISTERED",
        title: `New ${u.role.charAt(0) + u.role.slice(1).toLowerCase()} Registered`,
        description: `${u.fullName} joined the platform.`,
        timestamp: u.createdAt,
        iconType: "USER"
      });
    }

    // Enrollments
    for (const e of recentEnrollments) {
      activities.push({
        id: `enr-${e.enrollmentId}`,
        activityType: "COURSE_ENROLLMENT",
        title: "Student Enrolled in Course",
        description: `${e.student?.user?.fullName || "Student"} enrolled in ${e.batch?.course?.courseName || "Course"} (${e.batch?.batchName || "Batch"}).`,
        timestamp: e.enrolledAt,
        iconType: "GRADUATION"
      });
    }

    // Payments
    for (const p of recentPayments) {
      activities.push({
        id: `pay-${p.paymentId}`,
        activityType: "PAYMENT_RECEIVED",
        title: "Payment Received",
        description: `${p.enrollment?.student?.user?.fullName || "Student"} paid Rs. ${parseFloat(p.amount || 0).toLocaleString()} via ${p.paymentMethod}.`,
        timestamp: p.paidAt,
        iconType: "PAYMENT"
      });
    }

    // Materials
    for (const m of recentMaterials) {
      activities.push({
        id: `mat-${m.materialId}`,
        activityType: "MATERIAL_UPLOADED",
        title: "Study Material Uploaded",
        description: `"${m.title}" added to ${m.batch?.course?.courseName || "Course"}.`,
        timestamp: m.uploadedAt,
        iconType: "FILE"
      });
    }

    // Exams
    for (const ex of recentExams) {
      activities.push({
        id: `exam-act-${ex.examId}`,
        activityType: "EXAM_SCHEDULED",
        title: "Exam Scheduled",
        description: `"${ex.title}" created for ${ex.batch?.course?.courseName || "Course"}.`,
        timestamp: ex.startAt,
        iconType: "EXAM"
      });
    }

    // Submissions
    for (const sub of recentSubmissions) {
      activities.push({
        id: `sub-${sub.submissionId}`,
        activityType: "ASSIGNMENT_SUBMISSION",
        title: "Assignment Submitted",
        description: `${sub.student?.user?.fullName || "Student"} submitted work for "${sub.assignment?.title || "Assignment"}".`,
        timestamp: sub.submittedAt,
        iconType: "CHECK"
      });
    }

    // Exam Attempts
    for (const att of recentAttempts) {
      activities.push({
        id: `att-${att.attemptId}`,
        activityType: "EXAM_ATTEMPT",
        title: "Exam Attempt Recorded",
        description: `${att.student?.user?.fullName || "Student"} took part in "${att.exam?.title || "Exam"}".`,
        timestamp: att.startedAt,
        iconType: "EXAM"
      });
    }

    // Sort by timestamp desc
    activities.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    return activities.slice(0, limit);
  }

  /**
   * Get actionable attention items for administrator
   */
  async getAttentionRequired() {
    const now = new Date();
    const fortyEightHoursLater = new Date(now.getTime() + 48 * 60 * 60 * 1000);

    const [
      overdueInstallments,
      ungradedSubmissions,
      highCapacityBatches,
      imminentExams,
      unpaidRegistrations
    ] = await Promise.all([
      prisma.paymentInstallment.findMany({
        where: {
          OR: [
            { status: "OVERDUE" },
            {
              status: "UNPAID",
              dueDate: { lt: now }
            }
          ]
        },
        select: {
          amountDue: true
        }
      }),
      prisma.assignmentSubmission.count({
        where: { status: "SUBMITTED" }
      }),
      prisma.batch.findMany({
        where: { status: "ACTIVE" },
        include: {
          course: { select: { courseName: true } },
          _count: {
            select: {
              enrollments: {
                where: { status: { in: ["ACTIVE", "SUSPENDED"] } }
              }
            }
          }
        }
      }),
      prisma.exam.findMany({
        where: {
          status: "PUBLISHED",
          startAt: {
            gte: now,
            lte: fortyEightHoursLater
          }
        },
        include: {
          batch: {
            include: {
              course: { select: { courseName: true } }
            }
          }
        }
      }),
      unpaidRegistrationRepository.count()
    ]);

    const totalOverdueAmount = overdueInstallments.reduce(
      (sum, i) => sum + parseFloat(i.amountDue || 0),
      0
    );

    const nearCapacityBatches = highCapacityBatches
      .map((b) => {
        const enrolled = b._count.enrollments;
        const cap = b.capacity || 1;
        const pct = Math.round((enrolled / cap) * 100);
        return {
          batchId: b.batchId,
          batchName: b.batchName,
          courseName: b.course?.courseName,
          enrolled,
          capacity: b.capacity,
          pct
        };
      })
      .filter((b) => b.pct >= 85);

    const alerts = [];

    if (overdueInstallments.length > 0) {
      alerts.push({
        id: "alert-overdue-payments",
        type: "PAYMENT_OVERDUE",
        severity: "CRITICAL",
        title: `${overdueInstallments.length} Overdue Payment${overdueInstallments.length > 1 ? "s" : ""}`,
        description: `Total of Rs. ${totalOverdueAmount.toLocaleString()} is currently past due across enrolled cohorts.`,
        actionLabel: "Review Overdue Payments",
        actionHref: "/admin/dashboard#payments",
        count: overdueInstallments.length
      });
    }

    if (unpaidRegistrations > 0) {
      alerts.push({
        id: "alert-unpaid-registrations",
        type: "UNPAID_REGISTRATIONS",
        severity: "WARNING",
        title: `${unpaidRegistrations} Registration${unpaidRegistrations > 1 ? "s" : ""} Without a Bank Slip`,
        description: "They registered but have not uploaded a bank slip. You can email them a reminder.",
        actionLabel: "View Unpaid Registrations",
        actionHref: "/admin/unpaid-registrations",
        count: unpaidRegistrations
      });
    }

    if (ungradedSubmissions > 0) {
      alerts.push({
        id: "alert-ungraded-submissions",
        type: "UNGRADED_SUBMISSIONS",
        severity: "WARNING",
        title: `${ungradedSubmissions} Assignment Submission${ungradedSubmissions > 1 ? "s" : ""} Pending Review`,
        description: "Student submissions are awaiting tutor/instructor evaluation.",
        actionLabel: "Review Submissions",
        actionHref: "/admin/quizzes",
        count: ungradedSubmissions
      });
    }

    if (nearCapacityBatches.length > 0) {
      alerts.push({
        id: "alert-near-capacity",
        type: "CAPACITY_WARNING",
        severity: "INFO",
        title: `${nearCapacityBatches.length} Batch${nearCapacityBatches.length > 1 ? "es" : ""} Near Seat Capacity`,
        description: `Batches including ${nearCapacityBatches.map((b) => b.batchName).join(", ")} are at 85%+ capacity.`,
        actionLabel: "Manage Batches",
        actionHref: "/admin/batches",
        count: nearCapacityBatches.length
      });
    }

    if (imminentExams.length > 0) {
      alerts.push({
        id: "alert-imminent-exams",
        type: "UPCOMING_EXAM",
        severity: "INFO",
        title: `${imminentExams.length} Exam${imminentExams.length > 1 ? "s" : ""} Starting Within 48 Hours`,
        description: `Upcoming assessments: ${imminentExams.map((e) => `"${e.title}"`).join(", ")}.`,
        actionLabel: "View Quizzes",
        actionHref: "/admin/quizzes",
        count: imminentExams.length
      });
    }

    return alerts;
  }

  /**
   * Get student registration and enrollment monthly trend for past 6 months
   */
  async getStudentEnrollmentTrend() {
    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 5);
    sixMonthsAgo.setDate(1);
    sixMonthsAgo.setHours(0, 0, 0, 0);

    const [users, enrollments] = await Promise.all([
      prisma.user.findMany({
        where: {
          role: "STUDENT",
          createdAt: { gte: sixMonthsAgo }
        },
        select: { createdAt: true }
      }),
      prisma.enrollment.findMany({
        where: {
          enrolledAt: { gte: sixMonthsAgo }
        },
        select: { enrolledAt: true }
      })
    ]);

    return { users, enrollments };
  }
}

module.exports = new AdminRepository();
