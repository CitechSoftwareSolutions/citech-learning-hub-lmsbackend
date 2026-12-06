const sessionService = require("../services/session.service");

/**
 * Controller to generate session schedule for a batch
 * POST /api/batches/:batchId/sessions/generate
 */
async function generateBatchSchedule(req, res) {
  try {
    const sessions = await sessionService.generateSchedule(req.params.batchId, req.body);
    return res.status(201).json({
      success: true,
      message: `Generated ${sessions.length} session(s) successfully`,
      data: sessions,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error("Error generating schedule:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

/**
 * Controller to retrieve all sessions for a batch
 * GET /api/batches/:batchId/sessions
 */
async function getBatchSessions(req, res) {
  try {
    const sessions = await sessionService.getSessions(req.params.batchId);
    return res.status(200).json({
      success: true,
      message: "Sessions retrieved successfully",
      data: sessions,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error("Error retrieving sessions:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

/**
 * Controller to update session (e.g. liveUrl)
 * PATCH /api/sessions/:sessionId
 */
async function updateSession(req, res) {
  try {
    const updated = await sessionService.updateSession(req.params.sessionId, req.body);
    return res.status(200).json({
      success: true,
      message: "Session updated successfully",
      data: updated,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error("Error updating session:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

/**
 * Controller to reschedule an individual session
 * PATCH /api/sessions/:sessionId/reschedule
 */
async function rescheduleSession(req, res) {
  try {
    const rescheduled = await sessionService.rescheduleSession(req.params.sessionId, req.body);
    return res.status(200).json({
      success: true,
      message: "Session rescheduled successfully",
      data: rescheduled,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error("Error rescheduling session:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

/** POST /api/batches/:batchId/sessions - add one extra session (ADMIN, or a lecturer of the batch) */
async function addExtraSession(req, res) {
  try {
    const sessions = await sessionService.addExtraSession(req.params.batchId, req.body, req.user);
    return res.status(201).json({ success: true, message: "Extra session added", data: sessions });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
    console.error("Error adding extra session:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

/** DELETE /api/sessions/:sessionId - remove a session that has not started */
async function deleteSession(req, res) {
  try {
    const data = await sessionService.deleteUpcomingSession(req.params.sessionId, req.user);
    return res.status(200).json({ success: true, message: "Session removed", data });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
    console.error("Error removing session:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
}

async function setBatchZoomLink(req, res) {
  try {
    const data = await sessionService.setBatchZoomLink(req.params.batchId, req.body || {});
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
}

module.exports = {
  setBatchZoomLink,
  addExtraSession,
  deleteSession,
  generateBatchSchedule,
  getBatchSessions,
  updateSession,
  rescheduleSession,
};
