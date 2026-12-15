const express = require("express");
const controller = require("../controllers/courseBundle.controller");
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");

// Admin: bundle offers (courses sold together for less)
const router = express.Router();
router.use(authenticateToken, authorizeRoles("ADMIN"));

router.get("/", controller.list);
router.post("/", controller.create);
router.get("/:bundleId", controller.get);
router.put("/:bundleId", controller.update);
router.post("/:bundleId/end", controller.end);
router.delete("/:bundleId", controller.remove);

module.exports = router;
