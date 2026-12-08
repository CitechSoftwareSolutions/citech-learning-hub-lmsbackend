const batchService = require("../services/batch.service");

/**
 * Controller to handle batch creation (LMS-BATCH-01)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function createBatch(req, res, next) {
  try {
    const batch = await batchService.createBatch(req.body);

    return res.status(201).json({
      success: true,
      message: "Batch created successfully",
      data: batch,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    // Handle foreign key constraint error if course does not exist
    if (error.code === "P2003") {
      return res.status(404).json({
        success: false,
        message: "Referenced course not found",
      });
    }

    // Handle potential unique constraint errors (P2002)
    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "A batch with conflicting unique attributes already exists",
      });
    }

    console.error("Error creating batch:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle listing and filtering batches (LMS-BATCH-02)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function getBatches(req, res, next) {
  try {
    const batches = await batchService.getBatches(req.query);

    return res.status(200).json({
      success: true,
      message: "Batches retrieved successfully",
      data: batches,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error retrieving batches:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle retrieving a single batch by ID (LMS-BATCH-02)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function getBatchById(req, res, next) {
  try {
    const batch = await batchService.getBatchById(req.params.batchId);

    return res.status(200).json({
      success: true,
      message: "Batch retrieved successfully",
      data: batch,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error retrieving batch details:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle assigning a student to a batch (LMS-BATCH-03)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function assignStudentToBatch(req, res, next) {
  try {
    const enrollment = await batchService.assignStudentToBatch(
      req.params.batchId,
      req.body
    );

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

    if (error.code === "P2003") {
      return res.status(404).json({
        success: false,
        message: "Referenced batch or student not found",
      });
    }

    console.error("Error assigning student to batch:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle deleting a batch (LMS-BATCH-04)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function deleteBatch(req, res, next) {
  try {
    const deletedBatch = await batchService.deleteBatch(req.params.batchId);

    return res.status(200).json({
      success: true,
      message: "Batch deleted successfully",
      data: deletedBatch,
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
        message: "Cannot delete batch: foreign key constraint violation on dependent records",
      });
    }

    if (error.code === "P2025") {
      return res.status(404).json({
        success: false,
        message: "Batch not found",
      });
    }

    console.error("Error deleting batch:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/** Shared tail of the handlers below: the service's own status codes, else a 500 */
function sendError(res, error, label) {
  if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
  console.error(label, error);
  return res.status(500).json({ success: false, message: "Internal server error" });
}

/** PATCH /api/batches/:batchId - edit a batch's details */
async function updateBatch(req, res) {
  try {
    const batch = await batchService.updateBatchDetails(req.params.batchId, req.body);
    return res.status(200).json({ success: true, message: "Batch updated", data: batch });
  } catch (error) {
    return sendError(res, error, "Error updating batch:");
  }
}

/** PATCH /api/batches/:batchId/whatsapp-group - set or clear the batch's WhatsApp group link */
async function updateBatchGroupLink(req, res) {
  try {
    const batch = await batchService.updateBatchGroupLink(req.params.batchId, req.body);
    return res.status(200).json({ success: true, message: "WhatsApp group link saved", data: batch });
  } catch (error) {
    return sendError(res, error, "Error saving batch WhatsApp group link:");
  }
}

/** POST /api/batches/:batchId/send-group-link - email the link to every student in the batch */
async function sendBatchGroupLink(req, res) {
  try {
    const data = await batchService.sendBatchGroupLink(req.params.batchId);
    return res.status(200).json({ success: true, message: `WhatsApp group link sent to ${data.sent} of ${data.total} students`, data });
  } catch (error) {
    return sendError(res, error, "Error sending batch WhatsApp group link:");
  }
}

/** GET /api/batches/suggest-name?courseId=&startDate= */
async function suggestBatchName(req, res, next) {
  try {
    const data = await batchService.suggestBatchName(req.query);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
    return next(error);
  }
}

/** GET /api/batches/:batchId/students - the students in a batch */
async function listBatchStudents(req, res) {
  try {
    const data = await batchService.listBatchStudents(req.params.batchId);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return sendError(res, error, "Error listing batch students:");
  }
}

/** PATCH /api/batches/:batchId/students/:enrollmentId - change status/access/team, or move to another batch */
async function updateBatchStudent(req, res) {
  try {
    const data = await batchService.updateBatchStudent(req.params.batchId, req.params.enrollmentId, req.body);
    const moved = data.batchId !== Number(req.params.batchId);
    return res.status(200).json({ success: true, message: moved ? "Student moved" : "Student updated", data });
  } catch (error) {
    return sendError(res, error, "Error updating batch student:");
  }
}

/** DELETE /api/batches/:batchId/students/:enrollmentId - take a student out of a batch */
async function removeBatchStudent(req, res) {
  try {
    const data = await batchService.removeBatchStudent(req.params.batchId, req.params.enrollmentId);
    return res.status(200).json({ success: true, message: "Student removed from the batch", data });
  } catch (error) {
    return sendError(res, error, "Error removing batch student:");
  }
}

module.exports = {
  listBatchStudents,
  updateBatchStudent,
  removeBatchStudent,
  suggestBatchName,
  updateBatch,
  updateBatchGroupLink,
  sendBatchGroupLink,
  createBatch,
  getBatches,
  getBatchById,
  assignStudentToBatch,
  deleteBatch,
};
