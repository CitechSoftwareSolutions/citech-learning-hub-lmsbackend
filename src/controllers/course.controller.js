const courseService = require("../services/course.service");

/**
 * Controller to handle course creation (LMS-COURSE-01)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function createCourse(req, res, next) {
  try {
    const course = await courseService.createCourse(req.body, req.user?.userId);

    return res.status(201).json({
      success: true,
      message: "Course created successfully",
      data: course,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    // Handle potential Prisma unique constraint errors (P2002)
    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "A course with conflicting unique attributes already exists",
      });
    }

    // Handle Prisma transaction timeout (P2028)
    if (error.code === "P2028") {
      return res.status(503).json({
        success: false,
        message: "Database transaction timed out. Please try again.",
      });
    }

    // Centralized/unhandled error handling
    console.error("Error creating course:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle listing and filtering courses (LMS-COURSE-02)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function getCourses(req, res, next) {
  try {
    const courses = await courseService.getCourses(req.query);

    return res.status(200).json({
      success: true,
      message: "Courses retrieved successfully",
      count: courses.length,
      data: courses,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error retrieving courses:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle retrieving a single course by ID (LMS-COURSE-02)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function getCourseById(req, res, next) {
  try {
    const courseId = req.params.courseId || req.params.id;
    const course = await courseService.getCourseById(courseId);

    return res.status(200).json({
      success: true,
      message: "Course retrieved successfully",
      data: course,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error retrieving course details:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle updating a course (LMS-COURSE-03)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function updateCourse(req, res, next) {
  try {
    const courseId = req.params.courseId || req.params.id;
    const updatedCourse = await courseService.updateCourse(
      courseId,
      req.body,
      req.user?.userId
    );

    return res.status(200).json({
      success: true,
      message: "Course updated successfully",
      data: updatedCourse,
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
        message: "A course with conflicting unique attributes already exists",
      });
    }

    if (error.code === "P2025") {
      return res.status(404).json({
        success: false,
        message: "Course not found",
      });
    }

    if (error.code === "P2028") {
      return res.status(503).json({
        success: false,
        message: "Database transaction timed out. Please try again.",
      });
    }

    console.error("Error updating course:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle deleting a course (LMS-COURSE-04)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function deleteCourse(req, res, next) {
  try {
    const courseId = req.params.courseId || req.params.id;
    const deletedCourse = await courseService.deleteCourse(courseId);

    return res.status(200).json({
      success: true,
      message: "Course deleted successfully",
      data: deletedCourse,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    if (error.code === "P2003") {
      return res.status(409).json({
        success: false,
        message: "Cannot delete course: foreign key constraint violation on dependent records",
      });
    }

    if (error.code === "P2025") {
      return res.status(404).json({
        success: false,
        message: "Course not found",
      });
    }

    console.error("Error deleting course:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to list modules for a course
 */
async function listModules(req, res, next) {
  try {
    const courseId = req.params.courseId;
    const modules = await courseService.listModules(courseId);
    return res.status(200).json({
      success: true,
      message: "Modules retrieved successfully",
      count: modules.length,
      data: modules,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error("Error listing modules:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

/**
 * Controller to create a module for a course
 */
async function createModule(req, res, next) {
  try {
    const courseId = req.params.courseId;
    const bannerFile = req.files?.banner?.[0] || null;
    const curriculumFile = req.files?.curriculum?.[0] || null;
    const module = await courseService.createModule(courseId, req.body, bannerFile, curriculumFile);
    return res.status(201).json({
      success: true,
      message: "Module created successfully",
      data: module,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error("Error creating module:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

/**
 * Controller to update a module
 */
async function updateModule(req, res, next) {
  try {
    const { courseId, moduleId } = req.params;
    const bannerFile = req.files?.banner?.[0] || null;
    const curriculumFile = req.files?.curriculum?.[0] || null;
    const updated = await courseService.updateModule(courseId, moduleId, req.body, bannerFile, curriculumFile);
    return res.status(200).json({
      success: true,
      message: "Module updated successfully",
      data: updated,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error("Error updating module:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

/**
 * Controller to delete a module
 */
async function deleteModule(req, res, next) {
  try {
    const { courseId, moduleId } = req.params;
    const deleted = await courseService.deleteModule(courseId, moduleId);
    return res.status(200).json({
      success: true,
      message: "Module deleted successfully",
      data: deleted,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    if (error.code === "P2003") {
      return res.status(409).json({ success: false, message: "Cannot delete module: it has dependent records" });
    }
    console.error("Error deleting module:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

module.exports = {
  createCourse,
  getCourses,
  getCourseById,
  updateCourse,
  deleteCourse,
  listModules,
  createModule,
  updateModule,
  deleteModule,
};
