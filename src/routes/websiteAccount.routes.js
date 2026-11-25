const express = require("express");
const controller = require("../controllers/websiteAccount.controller");
const { requireWebsiteKey } = require("../middleware/websiteKey.middleware");

// Public website accounts. Only the website's server may call these: it sends
// WEBSITE_API_KEY and passes the id of the account signed in to the website.
// Mounted at /api/website/users.
const router = express.Router();
router.use(requireWebsiteKey);

// POST /api/website/users/register - email + password sign-up
router.post("/register", controller.register);

// POST /api/website/users/login - email + password sign-in
router.post("/login", controller.login);

// POST /api/website/users/oauth - Google sign-in (creates or links the account)
router.post("/oauth", controller.signInWithProvider);

// GET /api/website/users/:userId - the account (never the password hash)
router.get("/:userId", controller.getUser);

// PATCH /api/website/users/:userId - update the name
router.patch("/:userId", controller.updateProfile);

// POST /api/website/users/:userId/password - change the password
router.post("/:userId/password", controller.changePassword);

// GET /api/website/users/:userId/video-views?courseId= - preview videos watched
router.get("/:userId/video-views", controller.listVideoViews);

// POST /api/website/users/:userId/video-views - record a preview video as watched
router.post("/:userId/video-views", controller.recordVideoView);

// GET /api/website/users/:userId/legacy-registrations?status=paid - pre-LMS registrations
router.get("/:userId/legacy-registrations", controller.listLegacyRegistrations);

module.exports = router;
