const express = require("express");
const controller = require("../controllers/liveAdmin.controller");
const { authenticateToken, authorizeRoles } = require("../middleware/auth.middleware");

// Admin: lecturers, their courses and batches
const router = express.Router();
router.use(authenticateToken, authorizeRoles("ADMIN"));

router.get("/lecturers", controller.listLecturers);
router.post("/lecturers", controller.createLecturer);
router.patch("/lecturers/:instructorId", controller.updateLecturer);
router.post("/lecturers/:instructorId/set-password-email", controller.resendSetPasswordEmail);
router.put("/lecturers/:instructorId/batches", controller.setLecturerBatches);
router.get("/courses/:courseId/lecturers", controller.getCourseLecturers);
router.put("/courses/:courseId/lecturers", controller.setCourseLecturers);
router.get("/batches", controller.listBatches);

module.exports = router;
