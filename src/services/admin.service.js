const adminRepository = require("../repositories/admin.repository");
const eventRevenue = require("./eventRevenue.service");

/**
 * Format relative time (e.g. "5m ago", "2h ago", "Yesterday")
 */
function getRelativeTime(date) {
  if (!date) return "Recently";
  const now = new Date();
  const diffMs = now.getTime() - new Date(date).getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffSec < 60) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHour < 24) return `${diffHour}h ago`;
  if (diffDay === 1) return "Yesterday";
  if (diffDay < 30) return `${diffDay}d ago`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth}mo ago`;
  return `${Math.floor(diffMonth / 12)}y ago`;
}

/**
 * Get date range according to filter
 */
function getDateRange(timeRange = "month") {
  const now = new Date();
  const startDate = new Date();
  const endDate = new Date(now);

  switch (timeRange) {
    case "today":
      startDate.setHours(0, 0, 0, 0);
      endDate.setHours(23, 59, 59, 999);
      break;
    case "week":
      startDate.setDate(now.getDate() - 6);
      startDate.setHours(0, 0, 0, 0);
      endDate.setHours(23, 59, 59, 999);
      break;
    case "6months":
      startDate.setMonth(now.getMonth() - 5, 1);
      startDate.setHours(0, 0, 0, 0);
      endDate.setHours(23, 59, 59, 999);
      break;
    case "year":
      startDate.setMonth(0, 1);
      startDate.setHours(0, 0, 0, 0);
      endDate.setMonth(11, 31);
      endDate.setHours(23, 59, 59, 999);
      break;
    case "month":
    default:
      startDate.setDate(now.getDate() - 29);
      startDate.setHours(0, 0, 0, 0);
      endDate.setHours(23, 59, 59, 999);
      break;
  }

  return { startDate, endDate };
}

class AdminService {
  /**
   * Get complete admin dashboard payload
   */
  async getAdminDashboard(query = {}) {
    const timeRange = (query.timeRange || "month").toLowerCase();
    const { startDate, endDate } = getDateRange(timeRange);

    let [
      summaryMetrics,
      rawPayments,
      allInstallments,
      revenueByCourse,
      recentPaymentsRaw,
      paymentAlerts,
      trendingCourses,
      batchOverview,
      upcomingEvents,
      recentActivitiesRaw,
      attentionRequired,
      studentTrendRaw,
      paidEventBookings
    ] = await Promise.all([
      adminRepository.getSummaryMetrics(startDate, endDate),
      adminRepository.getRevenueData(startDate, endDate),
      adminRepository.getAllInstallments(),
      adminRepository.getRevenueByCourse(),
      adminRepository.getRecentPayments(20),
      adminRepository.getPaymentAlerts(15),
      adminRepository.getTrendingCourses(10),
      adminRepository.getBatchOverview(),
      adminRepository.getUpcomingEvents(15),
      adminRepository.getRecentSystemActivities(25),
      adminRepository.getAttentionRequired(),
      adminRepository.getStudentEnrollmentTrend(),
      eventRevenue.listPaidBookings()
    ]);

    // Workshops and mock exams are paid through their own booking tables, so fold them in here:
    // every revenue figure below is courses + workshops + mock exams.
    const eventsInPeriod = paidEventBookings.filter((r) => eventRevenue.inRange(r, startDate, endDate));
    const courseTotals = { total: summaryMetrics.totalRevenue, period: summaryMetrics.periodRevenue, periodCount: summaryMetrics.periodPaymentsCount };
    summaryMetrics.totalRevenue += eventRevenue.totalOf(paidEventBookings).amount;
    summaryMetrics.periodRevenue += eventRevenue.totalOf(eventsInPeriod).amount;
    summaryMetrics.periodPaymentsCount += eventsInPeriod.length;
    const courseRevenuePayments = rawPayments;
    rawPayments = [...rawPayments, ...eventsInPeriod.map((r) => ({ amount: r.amount, paidAt: r.paidAt }))];

    // 1. Process Revenue Chart Time-Series
    const chartSeries = this.buildRevenueTimeSeries(rawPayments, timeRange, startDate, endDate);

    // 2. Process Payment Status Breakdown
    const now = new Date();
    let totalPaid = 0;
    let paidCount = 0;
    let totalPending = 0;
    let pendingCount = 0;
    let totalOverdue = 0;
    let overdueCount = 0;

    // Use successful payments for total paid
    totalPaid = summaryMetrics.totalRevenue;
    paidCount = rawPayments.length;

    for (const inst of allInstallments) {
      const amount = parseFloat(inst.amountDue || 0);
      const isOverdue =
        inst.status === "OVERDUE" ||
        (inst.status === "UNPAID" && new Date(inst.dueDate) < now);

      if (inst.status === "PAID") {
        continue;
      }

      if (isOverdue) {
        totalOverdue += amount;
        overdueCount += 1;
      } else {
        totalPending += amount;
        pendingCount += 1;
      }
    }

    const grandTotalFinancials = totalPaid + totalPending + totalOverdue;
    const paymentStatusBreakdown = {
      paid: {
        amount: totalPaid,
        count: paidCount,
        pct: grandTotalFinancials > 0 ? Math.round((totalPaid / grandTotalFinancials) * 100) : 100
      },
      pending: {
        amount: totalPending,
        count: pendingCount,
        pct: grandTotalFinancials > 0 ? Math.round((totalPending / grandTotalFinancials) * 100) : 0
      },
      overdue: {
        amount: totalOverdue,
        count: overdueCount,
        pct: grandTotalFinancials > 0 ? Math.round((totalOverdue / grandTotalFinancials) * 100) : 0
      },
      totalAmount: grandTotalFinancials
    };

    // 3. Format Recent Payments
    const recentPayments = recentPaymentsRaw.map((p) => {
      const studentUser = p.enrollment?.student?.user;
      const course = p.enrollment?.batch?.course;
      const batch = p.enrollment?.batch;

      return {
        paymentId: p.paymentId,
        transactionRef: p.transactionRef,
        amount: parseFloat(p.amount || 0),
        paymentMethod: p.paymentMethod,
        status: p.status,
        paidAt: p.paidAt,
        student: {
          studentId: p.enrollment?.student?.studentId,
          studentCode: p.enrollment?.student?.studentCode,
          fullName: studentUser?.fullName || "Student",
          email: studentUser?.email,
          profileImage: studentUser?.profileImage
        },
        course: {
          courseId: course?.courseId,
          courseName: course?.courseName || "General Course"
        },
        batch: {
          batchId: batch?.batchId,
          batchName: batch?.batchName || "Main Batch"
        }
      };
    });

    const recentPaymentsAll = [
      ...recentPayments.map((p) => ({ ...p, source: "COURSE" })),
      ...paidEventBookings.map(eventRevenue.asRecentPayment),
    ]
      .sort((a, b) => new Date(b.paidAt) - new Date(a.paidAt))
      .slice(0, 20);

    // 4. Format Payment Alerts
    const formattedOverdue = paymentAlerts.overdueInstallments.map((inst) => {
      const studentUser = inst.enrollment?.student?.user;
      const course = inst.enrollment?.batch?.course;
      const dueDate = new Date(inst.dueDate);
      const daysOverdue = Math.max(0, Math.floor((now.getTime() - dueDate.getTime()) / (1000 * 60 * 60 * 24)));

      return {
        installmentId: inst.installmentId,
        installmentNo: inst.installmentNo,
        amountDue: parseFloat(inst.amountDue || 0),
        dueDate: inst.dueDate,
        daysOverdue,
        studentName: studentUser?.fullName || "Student",
        studentPhone: studentUser?.phone || null,
        studentEmail: studentUser?.email || null,
        courseName: course?.courseName || "Course"
      };
    });

    const formattedDueSoon = paymentAlerts.dueSoonInstallments.map((inst) => {
      const studentUser = inst.enrollment?.student?.user;
      const course = inst.enrollment?.batch?.course;

      return {
        installmentId: inst.installmentId,
        installmentNo: inst.installmentNo,
        amountDue: parseFloat(inst.amountDue || 0),
        dueDate: inst.dueDate,
        studentName: studentUser?.fullName || "Student",
        courseName: course?.courseName || "Course"
      };
    });

    // 5. Format Recent System Activities with relative time
    const recentActivities = recentActivitiesRaw.map((act) => ({
      ...act,
      relativeTime: getRelativeTime(act.timestamp)
    }));

    // 6. Build Student Enrollment Monthly Trend
    const studentEnrollmentTrend = this.buildStudentTrend(studentTrendRaw);

    return {
      summaryMetrics,
      revenueAnalytics: {
        timeRange,
        totalPeriodRevenue: rawPayments.reduce((s, p) => s + parseFloat(p.amount || 0), 0),
        chartSeries,
        paymentStatusBreakdown,
        revenueByCourse,
        // Where this period's money came from, and what each workshop / mock exam earned
        revenueBySource: [
          { source: "COURSE", label: "Courses", revenue: courseRevenuePayments.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0), count: courseRevenuePayments.length },
          { source: "WORKSHOP", label: "Workshops", revenue: eventRevenue.totalOf(eventsInPeriod, "WORKSHOP").amount, count: eventRevenue.totalOf(eventsInPeriod, "WORKSHOP").count },
          { source: "MOCK_EXAM", label: "Mock exams", revenue: eventRevenue.totalOf(eventsInPeriod, "MOCK_EXAM").amount, count: eventRevenue.totalOf(eventsInPeriod, "MOCK_EXAM").count },
        ],
        revenueByEvent: eventRevenue.byEvent(paidEventBookings),
      },
      recentPayments: recentPaymentsAll,
      paymentAlerts: {
        overdueInstallments: formattedOverdue,
        dueSoonInstallments: formattedDueSoon,
        totalOverdueCount: formattedOverdue.length,
        totalDueSoonCount: formattedDueSoon.length
      },
      trendingCourses,
      batchOverview,
      upcomingEvents,
      recentActivities,
      attentionRequired,
      studentEnrollmentTrend
    };
  }

  /**
   * Helper to build a continuous time-series array for revenue charts
   */
  buildRevenueTimeSeries(payments, timeRange, startDate, endDate) {
    const dateMap = new Map();

    if (timeRange === "today") {
      // 8 time-buckets across 24h: 00:00, 03:00, 06:00, 09:00, 12:00, 15:00, 18:00, 21:00
      for (let h = 0; h < 24; h += 3) {
        const label = `${String(h).padStart(2, "0")}:00`;
        dateMap.set(label, { label, revenue: 0, count: 0 });
      }

      for (const p of payments) {
        const h = new Date(p.paidAt).getHours();
        const bucket = Math.floor(h / 3) * 3;
        const label = `${String(bucket).padStart(2, "0")}:00`;
        if (dateMap.has(label)) {
          const item = dateMap.get(label);
          item.revenue += parseFloat(p.amount || 0);
          item.count += 1;
        }
      }
    } else if (timeRange === "week") {
      // 7 days breakdown: e.g. "Sep 15", "Sep 16"
      const cur = new Date(startDate);
      while (cur <= endDate) {
        const label = cur.toLocaleDateString("en-US", { month: "short", day: "numeric" });
        dateMap.set(label, { label, revenue: 0, count: 0, isoDate: cur.toISOString() });
        cur.setDate(cur.getDate() + 1);
      }

      for (const p of payments) {
        const label = new Date(p.paidAt).toLocaleDateString("en-US", { month: "short", day: "numeric" });
        if (dateMap.has(label)) {
          const item = dateMap.get(label);
          item.revenue += parseFloat(p.amount || 0);
          item.count += 1;
        }
      }
    } else if (timeRange === "month") {
      // 30 days daily breakdown
      const cur = new Date(startDate);
      while (cur <= endDate) {
        const label = cur.toLocaleDateString("en-US", { month: "short", day: "numeric" });
        dateMap.set(label, { label, revenue: 0, count: 0, isoDate: cur.toISOString() });
        cur.setDate(cur.getDate() + 1);
      }

      for (const p of payments) {
        const label = new Date(p.paidAt).toLocaleDateString("en-US", { month: "short", day: "numeric" });
        if (dateMap.has(label)) {
          const item = dateMap.get(label);
          item.revenue += parseFloat(p.amount || 0);
          item.count += 1;
        }
      }
    } else if (timeRange === "6months") {
      // 6 calendar months
      for (let i = 0; i < 6; i++) {
        const d = new Date(startDate.getFullYear(), startDate.getMonth() + i, 1);
        const label = d.toLocaleDateString("en-US", { month: "short", year: "2-digit" });
        dateMap.set(label, { label, revenue: 0, count: 0 });
      }

      for (const p of payments) {
        const label = new Date(p.paidAt).toLocaleDateString("en-US", { month: "short", year: "2-digit" });
        if (dateMap.has(label)) {
          const item = dateMap.get(label);
          item.revenue += parseFloat(p.amount || 0);
          item.count += 1;
        }
      }
    } else {
      // Year: 12 months (Jan - Dec) of current year
      const year = startDate.getFullYear();
      for (let m = 0; m < 12; m++) {
        const d = new Date(year, m, 1);
        const label = d.toLocaleDateString("en-US", { month: "short" });
        dateMap.set(label, { label, revenue: 0, count: 0 });
      }

      for (const p of payments) {
        const label = new Date(p.paidAt).toLocaleDateString("en-US", { month: "short" });
        if (dateMap.has(label)) {
          const item = dateMap.get(label);
          item.revenue += parseFloat(p.amount || 0);
          item.count += 1;
        }
      }
    }

    return Array.from(dateMap.values());
  }

  /**
   * Helper to build monthly student trend
   */
  buildStudentTrend(data) {
    const trendMap = new Map();
    const now = new Date();

    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const label = d.toLocaleDateString("en-US", { month: "short" });
      trendMap.set(label, { month: label, newStudents: 0, newEnrollments: 0 });
    }

    for (const u of data.users) {
      const label = new Date(u.createdAt).toLocaleDateString("en-US", { month: "short" });
      if (trendMap.has(label)) {
        trendMap.get(label).newStudents += 1;
      }
    }

    for (const e of data.enrollments) {
      const label = new Date(e.enrolledAt).toLocaleDateString("en-US", { month: "short" });
      if (trendMap.has(label)) {
        trendMap.get(label).newEnrollments += 1;
      }
    }

    return Array.from(trendMap.values());
  }
}

module.exports = new AdminService();
