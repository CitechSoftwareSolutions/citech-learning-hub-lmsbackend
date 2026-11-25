const express = require("express");
const router = express.Router();
const { authenticateToken } = require("../middleware/auth.middleware");
const announcementController = require("../controllers/announcement.controller");

/**
 * Student-facing announcements.
 *
 * Read-only on purpose: the only write a student can make is marking a
 * notification read, which the existing student notification routes already
 * handle. No reply, comment or edit endpoint exists here.
 *
 * This router must be mounted BEFORE student.route.js, because that router
 * declares GET /:id, which would otherwise capture "/announcements" and answer
 * with an invalid-student-ID error.
 */
router.get("/announcements", authenticateToken, announcementController.listMyAnnouncements);

module.exports = router;
