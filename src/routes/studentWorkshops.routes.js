const express = require("express");
const workshopController = require("../controllers/workshop.controller");
const { authenticateToken, requireStudent } = require("../middleware/auth.middleware");

// LMS students booking a seat at a workshop. Same flow as the
// website's public booking routes, but every booking is tied to the student's
// account and they can only see their own. Mounted at /api/student-workshops.
const router = express.Router();

router.use(authenticateToken, requireStudent);

// GET /api/student-workshops - upcoming workshops plus the student's confirmed bookings
router.get("/", workshopController.listStudentWorkshops);

// POST /api/student-workshops/:workshopId/bookings - the registration form
router.post("/:workshopId/bookings", workshopController.createStudentBooking);

// GET /api/student-workshops/bookings/:reference - one of the student's bookings
router.get("/bookings/:reference", workshopController.getStudentBooking);

// POST /api/student-workshops/bookings/:reference/checkout - start payment ({ returnUrl })
router.post("/bookings/:reference/checkout", workshopController.startStudentCheckout);

// POST /api/student-workshops/bookings/:reference/verify - confirm payment after returning
router.post("/bookings/:reference/verify", workshopController.verifyStudentBooking);

module.exports = router;
