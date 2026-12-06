const express = require("express");
const sessionController = require("../controllers/session.controller");
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");

const router = express.Router();

// PATCH /api/sessions/:sessionId - Update session (e.g. liveUrl)
router.patch(
  "/:sessionId",
  authenticateToken,
  authorizeRoles("ADMIN"),
  sessionController.updateSession
);

// PATCH /api/sessions/:sessionId/reschedule - Reschedule a single session
router.patch(
  "/:sessionId/reschedule",
  authenticateToken,
  authorizeRoles("ADMIN"),
  sessionController.rescheduleSession
);

// DELETE /api/sessions/:sessionId - Remove a session that has not started (ADMIN, or a lecturer of the batch)
router.delete(
  "/:sessionId",
  authenticateToken,
  authorizeRoles("ADMIN", "INSTRUCTOR"),
  sessionController.deleteSession
);

module.exports = router;
