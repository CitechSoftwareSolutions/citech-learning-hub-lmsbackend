const eventPassService = require("../services/eventPass.service");

/**
 * Every handler here is the guest's own link: the token in the URL identifies their booking, so
 * there is no other login. A made-up and an unknown link both answer 404, so links cannot be
 * probed, and nothing is cached because the answers depend on the time and on an admin's switch.
 */
function withPass(fn) {
  return async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      const loaded = await eventPassService.loadPass(req.params.token);
      if (!loaded) return res.status(404).json({ success: false, message: "This link is not valid" });
      const data = await fn(loaded, req);
      return res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };
}

/**
 * GET /api/public/event-pass/:token
 * Who the link belongs to and the one session it opens.
 */
const getPublicPass = withPass(async (loaded) => {
  eventPassService.recordVisit(loaded);
  return eventPassService.buildPublicView(loaded.kind, loaded.booking, loaded.event);
});

module.exports = { getPublicPass };
