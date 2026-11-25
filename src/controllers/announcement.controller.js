const announcementService = require("../services/announcement.service");

/**
 * Translate a thrown service error into a response.
 * @param {Error & {statusCode?: number}} error
 * @param {import("express").Response} res
 * @param {string} context
 */
function respondWithError(error, res, context) {
  if (error.statusCode) {
    return res.status(error.statusCode).json({
      success: false,
      message: error.message,
    });
  }

  console.error(`Error ${context}:`, error);
  return res.status(500).json({
    success: false,
    message: "Internal server error",
  });
}

/**
 * POST /api/announcements - create and deliver an announcement (ADMIN)
 */
async function createAnnouncement(req, res) {
  try {
    const result = await announcementService.createAnnouncement(
      req.body,
      req.files || [],
      req.user
    );

    return res.status(201).json({
      success: true,
      message: `Announcement delivered to ${result.recipientCount} student(s)`,
      data: result,
    });
  } catch (error) {
    return respondWithError(error, res, "creating announcement");
  }
}

/**
 * POST /api/announcements/preview-audience - recipient count without sending (ADMIN)
 */
async function previewAudience(req, res) {
  try {
    const result = await announcementService.previewAudience(req.body);

    return res.status(200).json({
      success: true,
      message: "Audience resolved successfully",
      data: result,
    });
  } catch (error) {
    return respondWithError(error, res, "previewing announcement audience");
  }
}

/**
 * GET /api/announcements - paginated list of sent announcements (ADMIN)
 */
async function listAnnouncements(req, res) {
  try {
    const { announcements, pagination } = await announcementService.listAnnouncements(req.query);

    return res.status(200).json({
      success: true,
      message: "Announcements retrieved successfully",
      data: announcements,
      pagination,
    });
  } catch (error) {
    return respondWithError(error, res, "retrieving announcements");
  }
}

/**
 * GET /api/announcements/:notificationId - detail with read statistics (ADMIN)
 */
async function getAnnouncementById(req, res) {
  try {
    const announcement = await announcementService.getAnnouncementDetail(
      req.params.notificationId
    );

    return res.status(200).json({
      success: true,
      message: "Announcement retrieved successfully",
      data: announcement,
    });
  } catch (error) {
    return respondWithError(error, res, "retrieving announcement");
  }
}

/**
 * DELETE /api/announcements/:notificationId - remove an announcement (ADMIN)
 */
async function deleteAnnouncement(req, res) {
  try {
    await announcementService.deleteAnnouncement(req.params.notificationId);

    return res.status(200).json({
      success: true,
      message: "Announcement deleted successfully",
    });
  } catch (error) {
    return respondWithError(error, res, "deleting announcement");
  }
}

/**
 * GET /api/announcements/:notificationId/attachments/:attachmentId
 * Authorized attachment download (ADMIN or a student it was delivered to).
 */
async function downloadAttachment(req, res) {
  try {
    const { downloadUrl } = await announcementService.getAttachmentForDownload(
      req.params.notificationId,
      req.params.attachmentId,
      req.user
    );

    return res.redirect(302, downloadUrl);
  } catch (error) {
    return respondWithError(error, res, "downloading announcement attachment");
  }
}

/**
 * GET /api/students/announcements - the caller's own announcements (STUDENT)
 *
 * Read-only by design: there is no reply or comment endpoint anywhere in this
 * controller, so a student can never write back to an announcement.
 */
async function listMyAnnouncements(req, res) {
  try {
    const userId = Number(req.user?.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(403).json({
        success: false,
        message: "An authenticated account is required to view announcements",
      });
    }

    const { announcements, pagination } = await announcementService.listAnnouncementsForUser(
      userId,
      req.query
    );

    return res.status(200).json({
      success: true,
      message: "Announcements retrieved successfully",
      data: announcements,
      pagination,
    });
  } catch (error) {
    return respondWithError(error, res, "retrieving student announcements");
  }
}

module.exports = {
  createAnnouncement,
  previewAudience,
  listAnnouncements,
  getAnnouncementById,
  deleteAnnouncement,
  downloadAttachment,
  listMyAnnouncements,
};
