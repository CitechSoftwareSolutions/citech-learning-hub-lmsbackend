const express = require("express");
const controller = require("../controllers/lecturerPortal.controller");
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");

// Lecturer portal: a signed-in lecturer's own batches, students and classes
const router = express.Router();
router.use(authenticateToken, authorizeRoles("INSTRUCTOR"));

router.get("/overview", controller.getOverview);
router.get("/batches", controller.listBatches);
router.get("/batches/:batchId", controller.getBatch);
router.patch("/password", controller.changePassword);
router.get("/earnings", controller.getEarnings);

module.exports = router;
