const bundleService = require("../services/courseBundle.service");

const wrap = (fn, status = 200) => async (req, res, next) => {
  try {
    const data = await fn(req);
    res.status(status).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  // Admin
  list: wrap(() => bundleService.listForAdmin()),
  get: wrap((req) => bundleService.getForAdmin(req.params.bundleId)),
  create: wrap((req) => bundleService.create(req.body, req.user?.userId), 201),
  update: wrap((req) => bundleService.update(req.params.bundleId, req.body)),
  end: wrap((req) => bundleService.end(req.params.bundleId)),
  remove: wrap((req) => bundleService.remove(req.params.bundleId)),
  // Website
  listPublic: wrap(() => bundleService.listPublic()),
  getPublic: wrap((req) => bundleService.getPublic(req.params.bundleId)),
  register: wrap(
    (req) => bundleService.register(req.params.bundleId, req.body, { websiteUserId: req.body?.websiteUserId || null }),
    201
  ),
};
