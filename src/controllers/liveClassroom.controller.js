const liveClassroomService = require("../services/liveClassroom.service");

const wrap = (fn) => async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    const data = await fn(req);
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

/** GET /api/live/status - whether the live classroom is set up */
const getStatus = wrap(async () => ({ configured: liveClassroomService.isConfigured() }));

/** GET /api/live/my-classes - classes the signed-in person can host or attend */
const listMyClasses = wrap((req) => liveClassroomService.listForUser(req.user));

/** POST /api/live/:kind/:id/join - a meeting token for this class */
const join = wrap((req) => liveClassroomService.joinAsUser(req.user, req.params.kind, req.params.id));

/** GET /api/live/:kind/:id/joins - who joined (hosts only) */
const listJoins = wrap((req) => liveClassroomService.listJoins(req.user, req.params.kind, req.params.id));

/** POST /api/public/event-pass/:token/live-join - website guest joins with their personal link */
const joinWithPass = wrap((req) => liveClassroomService.joinWithPass(req.params.token));

/** POST /api/public/free-courses/:courseId/sessions/:sessionId/join { name } - anyone joins a free course class */
const joinFreeCourseSession = wrap((req) =>
  liveClassroomService.joinFreeCourseSession(req.params.courseId, req.params.sessionId, req.body || {})
);

/** POST /api/live/course-session/:id/start and /end - the lecturer marks the class start and end */
const startClass = wrap((req) => liveClassroomService.startClass(req.user, req.params.id));
const endClass = wrap((req) => liveClassroomService.endClass(req.user, req.params.id));

module.exports = { getStatus, listMyClasses, join, listJoins, joinWithPass, joinFreeCourseSession, startClass, endClass };
