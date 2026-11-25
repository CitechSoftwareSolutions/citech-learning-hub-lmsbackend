const websiteAccountService = require("../services/websiteAccount.service");

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (error) {
    next(error);
  }
};

const ok = (res, data, message, status = 200) => res.status(status).json({ success: true, message, data });

module.exports = {
  register: handle(async (req, res) => ok(res, await websiteAccountService.register(req.body), "Account created", 201)),
  login: handle(async (req, res) => ok(res, await websiteAccountService.login(req.body), "Signed in")),
  signInWithProvider: handle(async (req, res) =>
    ok(res, await websiteAccountService.signInWithProvider(req.body), "Signed in")
  ),
  getUser: handle(async (req, res) => ok(res, await websiteAccountService.getUser(req.params.userId), "Account retrieved")),
  updateProfile: handle(async (req, res) =>
    ok(res, await websiteAccountService.updateProfile(req.params.userId, req.body), "Profile updated")
  ),
  changePassword: handle(async (req, res) =>
    ok(res, await websiteAccountService.changePassword(req.params.userId, req.body), "Password changed")
  ),
  listVideoViews: handle(async (req, res) =>
    ok(res, await websiteAccountService.listVideoViews(req.params.userId, req.query), "Video views retrieved")
  ),
  recordVideoView: handle(async (req, res) =>
    ok(res, await websiteAccountService.recordVideoView(req.params.userId, req.body), "Video view recorded")
  ),
  listLegacyRegistrations: handle(async (req, res) =>
    ok(res, await websiteAccountService.listLegacyRegistrations(req.params.userId, req.query), "Registrations retrieved")
  ),
};
