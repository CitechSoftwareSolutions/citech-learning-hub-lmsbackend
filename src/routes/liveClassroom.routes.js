const express = require("express");
const controller = require("../controllers/liveClassroom.controller");
const { authenticateToken } = require("../middleware/auth.middleware");

// Built-in live classroom. Every route needs a signed-in LMS user; what each person
// may do (host, attend, nothing) is decided per class in liveClassroom.service.
const router = express.Router();

router.get("/status", authenticateToken, controller.getStatus);
router.get("/my-classes", authenticateToken, controller.listMyClasses);
router.post("/course-session/:id/start", authenticateToken, controller.startClass);
router.post("/course-session/:id/end", authenticateToken, controller.endClass);
router.post("/:kind/:id/join", authenticateToken, controller.join);
router.get("/:kind/:id/joins", authenticateToken, controller.listJoins);

module.exports = router;
