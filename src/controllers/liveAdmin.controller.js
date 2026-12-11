const liveAdminService = require("../services/liveAdmin.service");

const wrap = (fn, status = 200) => async (req, res, next) => {
  try {
    const data = await fn(req);
    res.status(status).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  listLecturers: wrap(() => liveAdminService.listLecturers()),
  createLecturer: wrap((req) => liveAdminService.createLecturer(req.body), 201),
  updateLecturer: wrap((req) => liveAdminService.updateLecturer(req.params.instructorId, req.body)),
  resendSetPasswordEmail: wrap((req) => liveAdminService.resendSetPasswordEmail(req.params.instructorId)),
  setLecturerBatches: wrap((req) => liveAdminService.setLecturerBatches(req.params.instructorId, req.body)),
  listBatches: wrap(() => liveAdminService.listBatches()),
  getCourseLecturers: wrap((req) => liveAdminService.getCourseLecturers(req.params.courseId)),
  setCourseLecturers: wrap((req) => liveAdminService.setCourseLecturers(req.params.courseId, req.body)),
};
