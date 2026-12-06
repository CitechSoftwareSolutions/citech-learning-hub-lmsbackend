const lecturerPortalService = require("../services/lecturerPortal.service");
const lecturerPayService = require("../services/lecturerPay.service");

const wrap = (fn) => async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    res.status(200).json({ success: true, data: await fn(req) });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getOverview: wrap((req) => lecturerPortalService.getOverview(req.user)),
  listBatches: wrap((req) => lecturerPortalService.listBatches(req.user)),
  getBatch: wrap((req) => lecturerPortalService.getBatch(req.user, req.params.batchId)),
  changePassword: wrap((req) => lecturerPortalService.changePassword(req.user, req.body)),
  getEarnings: wrap((req) => lecturerPayService.getMyStatement(req.user.userId, req.query)),
};
