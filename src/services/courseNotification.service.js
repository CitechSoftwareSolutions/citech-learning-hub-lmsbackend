const announcementRepository = require("../repositories/announcement.repository");

/**
 * The plain-text message sent when a physical course's venue changes
 * @param {{courseName: string}} course
 * @param {string|null} previousVenue
 * @param {string|null} newVenue
 * @returns {{title: string, message: string}}
 */
function buildVenueChangeMessage(course, previousVenue, newVenue) {
  const title = `Venue updated: ${course.courseName}`.slice(0, 200);
  const lines = [];

  if (newVenue) {
    lines.push(`The venue for the physical classes of "${course.courseName}" has changed.`, "", "New venue:", newVenue);
    if (previousVenue) lines.push("", `Previous venue: ${previousVenue.replace(/\s+/g, " ")}`);
  } else {
    lines.push(
      `The venue for the physical classes of "${course.courseName}" has been withdrawn.`,
      "The new venue will be announced soon."
    );
    if (previousVenue) lines.push("", `Previous venue: ${previousVenue.replace(/\s+/g, " ")}`);
  }
  lines.push("", "Please contact the course administrators if you have any questions.");

  return { title, message: lines.join("\n") };
}

/**
 * Tell every student actively enrolled in a course that its physical venue changed.
 *
 * Enrollments do not record which format (online or physical) a student chose,
 * so every enrolled student of the course is told.
 *
 * @param {object} params
 * @param {{courseId: number, courseName: string}} params.course
 * @param {string|null} params.previousVenue
 * @param {string|null} params.newVenue
 * @param {number} params.createdBy userId of the admin who made the change
 * @returns {Promise<{notified: boolean, recipientCount: number, notificationId?: number}>}
 */
async function notifyVenueChange({ course, previousVenue, newVenue, createdBy }) {
  const recipientUserIds = [
    ...new Set(await announcementRepository.findUserIdsByCourseIds([course.courseId])),
  ];
  if (recipientUserIds.length === 0) {
    return { notified: false, recipientCount: 0 };
  }

  const { title, message } = buildVenueChangeMessage(course, previousVenue, newVenue);
  const notification = await announcementRepository.createAnnouncementWithRecipients({
    title,
    message,
    createdBy,
    targetType: "COURSE",
    audiences: [{ audienceType: "COURSE", targetId: course.courseId }],
    recipientUserIds,
  });

  return {
    notified: true,
    notificationId: notification.notificationId,
    recipientCount: recipientUserIds.length,
  };
}

module.exports = {
  buildVenueChangeMessage,
  notifyVenueChange,
};
