const express = require("express");
const controller = require("../controllers/courseRegistration.controller");
const { authenticateToken, requireAdmin } = require("../middleware/auth.middleware");
const { requireWebsiteKey } = require("../middleware/websiteKey.middleware");

// Website course registrations. The public routes live in public.route.js;
// these two need the website's shared secret or an admin login.

// Mounted at /api/website/course-registrations
const websiteRouter = express.Router();
websiteRouter.use(requireWebsiteKey);
// GET /api/website/course-registrations?websiteUserId= - courses a website login has paid for
websiteRouter.get("/", controller.listPaidForWebsiteUser);

// Mounted at /api/admin/course-registrations
const adminRouter = express.Router();
adminRouter.use(authenticateToken, requireAdmin);
// GET /api/admin/course-registrations?status=&courseId=&needsAttention=true&search=&page=&limit=
adminRouter.get("/", controller.listForAdmin);

module.exports = { websiteRouter, adminRouter };
