const examService = require("../services/exam.service");

/**
 * Controller to create an exam for a batch
 * POST /api/batches/:batchId/exams
 */
async function createBatchExam(req, res) {
  try {
    const exam = await examService.createExam(req.params.batchId, req.body, req.user?.userId);
    return res.status(201).json({
      success: true,
      message: "Exam created successfully",
      data: exam,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error("Error creating exam:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

/**
 * Controller to get all exams for a batch
 * GET /api/batches/:batchId/exams
 */
async function getBatchExams(req, res) {
  try {
    const exams = await examService.getExams(req.params.batchId);
    return res.status(200).json({
      success: true,
      message: "Exams retrieved successfully",
      data: exams,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error("Error retrieving exams:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

/**
 * Controller to update an exam
 * PATCH /api/exams/:examId
 */
async function updateExam(req, res) {
  try {
    const updated = await examService.updateExam(req.params.examId, req.body);
    return res.status(200).json({
      success: true,
      message: "Exam updated successfully",
      data: updated,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error("Error updating exam:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

/**
 * Controller to delete an exam
 * DELETE /api/exams/:examId
 */
async function deleteExam(req, res) {
  try {
    const deleted = await examService.deleteExam(req.params.examId);
    return res.status(200).json({
      success: true,
      message: "Exam deleted successfully",
      data: deleted,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error("Error deleting exam:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

module.exports = {
  createBatchExam,
  getBatchExams,
  updateExam,
  deleteExam,
};
