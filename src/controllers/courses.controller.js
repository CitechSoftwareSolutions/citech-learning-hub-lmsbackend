const prisma = require("../config/db");
const { verifyToken } = require("../middleware/auth.middleware");

function resolveStudentIdFromReq(req) {
  if (req.params?.student_id && !isNaN(Number(req.params.student_id))) {
    return Number(req.params.student_id);
  }
  if (req.params?.id && !isNaN(Number(req.params.id))) {
    return Number(req.params.id);
  }
  if (req.query?.student_id && !isNaN(Number(req.query.student_id))) {
    return Number(req.query.student_id);
  }
  const authHeader = req.headers?.authorization || req.headers?.Authorization;
  if (authHeader && typeof authHeader === "string") {
    const parts = authHeader.split(" ");
    if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
      const decoded = verifyToken(parts[1]);
      if (decoded?.studentId) {
        return Number(decoded.studentId);
      }
    }
  }
  return null;
}

async function listCourses(req, res) {
  try {
    const courses = await prisma.course.findMany({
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
      data: courses.map((c) => ({
        course_id: c.courseId,
        course_name: c.courseName,
        courseId: c.courseId,
        courseName: c.courseName,
        description: c.description,
        price: c.price,
        duration_weeks: c.durationWeeks,
        status: c.status,
        modules: c.modules?.map((m) => ({
          module_id: m.moduleId,
          course_id: m.courseId,
          module_name: m.moduleName,
          module_order: m.moduleOrder,
          description: m.description,
        })) || [],
      })),
    });
  } catch (err) {
    console.error("listCourses error:", err);
    return res.status(500).json({ success: false, data: null, message: "Failed to fetch courses" });
  }
}

async function listCourseModules(req, res) {
  const courseId = Number(req.params.course_id);

  try {
    const modules = await prisma.module.findMany({
      where: { courseId, status: "ACTIVE" },
      orderBy: { moduleOrder: "asc" },
    });

    return res.json({
      success: true,
      data: modules.map((m) => ({
        module_id: m.moduleId,
        course_id: m.courseId,
        module_name: m.moduleName,
        module_order: m.moduleOrder,
        description: m.description,
      })),
    });
  } catch (err) {
    console.error("listCourseModules error:", err);
    return res.status(500).json({ success: false, data: null, message: "Failed to fetch modules" });
  }
}

async function listEnrolledCourses(req, res) {
  try {
    let studentId = resolveStudentIdFromReq(req);

    if (studentId) {
      const enrollments = await prisma.enrollment.findMany({
        where: {
          studentId: Number(studentId),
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
    }

    // Fallback: If no enrollments exist for this student yet, return all active courses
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
  } catch (err) {
    console.error("listEnrolledCourses error:", err);
    return res.status(500).json({ success: false, data: null, message: "Failed to fetch enrolled courses" });
  }
}

async function listStudentEnrolledCourses(req, res) {
  const studentId = Number(req.params.student_id || req.params.id);
  req.query.student_id = studentId;
  return listEnrolledCourses(req, res);
}

module.exports = {
  listCourses,
  listCourseModules,
  listEnrolledCourses,
  listStudentEnrolledCourses,
};
