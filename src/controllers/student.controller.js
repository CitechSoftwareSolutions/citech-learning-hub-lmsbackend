const studentService = require("../services/student.service");
const { verifyToken } = require("../middleware/auth.middleware");

/**
 * The registration route is open to everyone, so whether an administrator is behind a request
 * is read from the bearer token if one is sent (a bad or missing token simply means "not an admin").
 */
function isAdminRequest(req) {
  if (req.user) return req.user.role === "ADMIN";
  const header = req.headers.authorization || "";
  const [scheme, token] = header.split(" ");
  if (!token || String(scheme).toLowerCase() !== "bearer") return false;
  return verifyToken(token)?.role === "ADMIN";
}

/**
 * Controller to handle student registration
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function registerStudent(req, res, next) {
  try {
    const data = await studentService.registerStudent(req.body, { isAdmin: isAdminRequest(req) });

    return res.status(201).json({
      success: true,
      message: "Student registered successfully",
      data,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    // Handle Prisma unique constraint violation
    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "An account with conflicting unique details already exists",
      });
    }

    console.error("Error in student registration:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error during registration",
    });
  }
}

/**
 * Controller to fetch next sequential student registration code
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function getNextStudentCode(req, res, next) {
  try {
    const studentCode = await studentService.generateStudentCode();
    return res.status(200).json({
      success: true,
      data: { studentCode },
      studentCode,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }
    console.error("Error generating next student code:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while generating student code",
    });
  }
}

/**
 * Controller to handle student listing, searching, and filtering
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function getStudents(req, res, next) {
  try {
    const result = await studentService.getStudents(req.query);

    return res.status(200).json({
      success: true,
      message: "Students fetched successfully",
      data: result.students,
      pagination: result.pagination,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error fetching students:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while fetching students",
    });
  }
}

/**
 * Controller to handle fetching single student profile by ID
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function getStudentById(req, res, next) {
  try {
    const student = await studentService.getStudentById(req.params.id, req.user);

    return res.status(200).json({
      success: true,
      message: "Student details fetched successfully",
      data: student,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error fetching student details:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while fetching student details",
    });
  }
}

/**
 * Controller to handle updating student profile data
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function updateStudent(req, res, next) {
  try {
    const updatedStudent = await studentService.updateStudent(req.params.id, req.body, req.user);

    return res.status(200).json({
      success: true,
      message: "Student updated successfully",
      data: updatedStudent,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "An account with conflicting unique details already exists",
      });
    }

    console.error("Error updating student details:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while updating student details",
    });
  }
}

/**
 * Controller to handle student deletion
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function deleteStudent(req, res, next) {
  try {
    const deletedStudent = await studentService.deleteStudent(req.params.id);

    return res.status(200).json({
      success: true,
      message: "Student deleted successfully",
      data: deletedStudent,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error deleting student:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while deleting student",
    });
  }
}

/**
 * Controller to handle bulk deleting students
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function bulkDeleteStudents(req, res, next) {
  try {
    const { studentIds } = req.body;
    const result = await studentService.bulkDeleteStudents(studentIds, req.user);

    return res.status(200).json({
      success: true,
      message: `Successfully deleted ${result.count} student(s)`,
      data: result,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error bulk deleting students:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while bulk deleting students",
    });
  }
}

/**
 * Controller to handle bulk updating student status
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function bulkUpdateStudentStatus(req, res, next) {
  try {
    const { studentIds, status } = req.body;
    const result = await studentService.bulkUpdateStudentStatus(studentIds, status, req.user);

    return res.status(200).json({
      success: true,
      message: `Successfully updated status to ${status} for ${result.count} student(s)`,
      data: result,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error bulk updating student status:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while bulk updating student status",
    });
  }
}

/**
 * Controller to assign an individual student to a batch
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function assignStudentToBatch(req, res, next) {
  try {
    const enrollment = await studentService.assignStudentToBatch(req.params.id, req.body, req.user);

    return res.status(201).json({
      success: true,
      message: "Student assigned to batch successfully",
      data: enrollment,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "Student is already assigned to this batch",
      });
    }

    console.error("Error assigning student to batch:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while assigning student to batch",
    });
  }
}

/**
 * Controller to bulk assign multiple students to a batch
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function bulkAssignStudentsToBatch(req, res, next) {
  try {
    const result = await studentService.bulkAssignStudentsToBatch(req.body, req.user);

    return res.status(201).json({
      success: true,
      message: "Students bulk assigned to batch successfully",
      data: result,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "Conflict: One or more students are already assigned to this batch",
      });
    }

    console.error("Error bulk assigning students to batch:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while bulk assigning students to batch",
    });
  }
}

/**
 * Controller to get all batch enrollments for a student
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function getStudentBatches(req, res, next) {
  try {
    const data = await studentService.getStudentBatches(req.params.id, req.user);

    return res.status(200).json({
      success: true,
      message: "Student batches fetched successfully",
      data,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error fetching student batches:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while fetching student batches",
    });
  }
}

/**
 * Controller to update student batch enrollment (give/block LMS access or update status)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function updateStudentBatchEnrollment(req, res, next) {
  try {
    const updatedEnrollment = await studentService.updateStudentBatchEnrollment(
      req.params.id,
      req.params.batchId,
      req.body,
      req.user
    );

    return res.status(200).json({
      success: true,
      message: "Student batch enrollment updated successfully",
      data: updatedEnrollment,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error updating student batch enrollment:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while updating student batch enrollment",
    });
  }
}

/**
 * Controller to unenroll a student from a batch
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function removeStudentFromBatch(req, res, next) {
  try {
    const result = await studentService.removeStudentFromBatch(req.params.id, req.params.batchId, req.user);

    return res.status(200).json({
      success: true,
      message: "Student unassigned from batch successfully",
      data: result,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error removing student from batch:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while removing student from batch",
    });
  }
}

/**
 * Controller to transfer a student between course batches
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function transferStudentBatch(req, res, next) {
  try {
    const result = await studentService.transferStudentBatch(req.params.id, req.body, req.user);

    return res.status(200).json({
      success: true,
      message: "Student transferred to new batch successfully",
      data: result,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "Student is already enrolled in the target batch",
      });
    }

    console.error("Error transferring student batch:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while transferring student batch",
    });
  }
}

/**
 * Controller to formally unenroll a student with reason and status change/deletion
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function unenrollStudentFromBatch(req, res, next) {
  try {
    const result = await studentService.unenrollStudentFromBatch(
      req.params.id,
      req.params.batchId,
      req.body,
      req.user
    );

    return res.status(200).json({
      success: true,
      message: "Student unenrolled from batch successfully",
      data: result,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error unenrolling student from batch:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while unenrolling student from batch",
    });
  }
}

/**
 * Controller to fetch student dashboard data
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function getStudentDashboard(req, res, next) {
  try {
    const data = await studentService.getStudentDashboard(req.user, req.query.studentId);
    return res.status(200).json({
      success: true,
      message: "Student dashboard data retrieved successfully",
      data,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error retrieving student dashboard:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while retrieving student dashboard",
    });
  }
}

/**
 * Controller to mark single notification as read
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function markNotificationRead(req, res, next) {
  try {
    const result = await studentService.markNotificationRead(req.user, req.params.id);
    return res.status(200).json({
      success: true,
      message: "Notification marked as read",
      data: result,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error marking notification as read:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while marking notification as read",
    });
  }
}

/**
 * Controller to mark all notifications as read
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function markAllNotificationsRead(req, res, next) {
  try {
    const result = await studentService.markAllNotificationsRead(req.user);
    return res.status(200).json({
      success: true,
      message: "All notifications marked as read",
      data: result,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error marking all notifications as read:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while marking all notifications as read",
    });
  }
}

/**
 * Controller to fetch all enrolled courses for a student
 */
async function getStudentEnrolledCourses(req, res, next) {
  try {
    const studentId = Number(req.params.id);
    if (isNaN(studentId)) {
      return res.status(400).json({ success: false, message: "Invalid student ID" });
    }

    const prisma = require("../config/db");
    const enrollments = await prisma.enrollment.findMany({
      where: {
        studentId,
        status: "ACTIVE",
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
          },
        },
      },
    });

    const courseMap = new Map();
    for (const enr of enrollments) {
      const c = enr.batch?.course;
      if (c && c.status === "ACTIVE" && !courseMap.has(c.courseId)) {
        courseMap.set(c.courseId, {
          course_id: c.courseId,
          course_name: c.courseName,
          courseId: c.courseId,
          courseName: c.courseName,
          description: c.description,
          price: c.price,
          duration_weeks: c.durationWeeks,
          status: c.status,
          batch_id: enr.batchId,
          batch_name: enr.batch?.batchName,
          modules:
            c.modules?.map((m) => ({
              module_id: m.moduleId,
              course_id: m.courseId,
              module_name: m.moduleName,
              module_order: m.moduleOrder,
              description: m.description,
            })) || [],
        });
      }
    }

    if (courseMap.size > 0) {
      return res.json({
        success: true,
        data: Array.from(courseMap.values()),
      });
    }

    // Fallback if no specific enrollments exist
    const allCourses = await prisma.course.findMany({
      where: { status: "ACTIVE" },
      orderBy: { courseId: "asc" },
      include: {
        modules: {
          where: { status: "ACTIVE" },
          orderBy: { moduleOrder: "asc" },
        },
      },
    });

    return res.json({
      success: true,
      data: allCourses.map((c) => ({
        course_id: c.courseId,
        course_name: c.courseName,
        courseId: c.courseId,
        courseName: c.courseName,
        description: c.description,
        price: c.price,
        duration_weeks: c.durationWeeks,
        status: c.status,
        modules:
          c.modules?.map((m) => ({
            module_id: m.moduleId,
            course_id: m.courseId,
            module_name: m.moduleName,
            module_order: m.moduleOrder,
            description: m.description,
          })) || [],
      })),
    });
  } catch (error) {
    console.error("getStudentEnrolledCourses error:", error);
    return res.status(500).json({ success: false, message: "Failed to fetch enrolled courses" });
  }
}

/**
 * Controller to fetch student payment access compliance & overdue status
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 */
async function getPaymentAccessStatus(req, res) {
  try {
    const paymentAccessService = require("../services/paymentAccess.service");
    let studentId = req.user?.studentId;

    if (!studentId && req.user?.userId) {
      const student = await prisma.student.findUnique({
        where: { userId: req.user.userId },
        select: { studentId: true },
      });
      studentId = student?.studentId;
    }

    if (!studentId && req.query.student_id) {
      studentId = Number(req.query.student_id);
    }

    if (!studentId) {
      return res.status(200).json({
        success: true,
        data: {
          hasOverdue: false,
          overdueCount: 0,
          overdueAmount: 0,
          overdueInstallments: [],
          extensions: [],
          message: "",
        },
      });
    }

    const accessData = await paymentAccessService.evaluateStudentAccess(studentId);
    const extensions = await paymentAccessService.listActiveExtensions(studentId);
    // Installments due soon: shown as a warning on every LMS page before they become overdue
    const upcomingInstallments = await require("../services/dues.service").upcomingForStudent(studentId);
    const overdueInstallments = accessData.overdueInstallments || [];
    const overdueAmount = overdueInstallments.reduce((sum, inst) => sum + Number(inst.amountDue || 0), 0);

    return res.status(200).json({
      success: true,
      data: {
        hasOverdue: accessData.hasOverduePayment,
        overdueCount: overdueInstallments.length,
        overdueAmount,
        overdueInstallments,
        upcomingInstallments,
        extensions,
        message: overdueInstallments.length > 0
          ? `You have ${overdueInstallments.length} overdue installment${overdueInstallments.length === 1 ? "" : "s"} totalling ${overdueAmount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`
          : "",
      },
    });
  } catch (error) {
    console.error("getPaymentAccessStatus error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to evaluate payment access status",
    });
  }
}

module.exports = {
  registerStudent,
  getNextStudentCode,
  getStudents,
  getStudentById,
  updateStudent,
  deleteStudent,
  bulkDeleteStudents,
  bulkUpdateStudentStatus,
  assignStudentToBatch,
  bulkAssignStudentsToBatch,
  getStudentBatches,
  updateStudentBatchEnrollment,
  removeStudentFromBatch,
  transferStudentBatch,
  unenrollStudentFromBatch,
  getStudentDashboard,
  markNotificationRead,
  markAllNotificationsRead,
  getStudentEnrolledCourses,
  getPaymentAccessStatus,
};



