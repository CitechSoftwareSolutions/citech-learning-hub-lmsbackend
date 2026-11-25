const express = require("express");
const mockExamController = require("../controllers/mockExam.controller");
const { authenticateToken, requireStudent } = require("../middleware/auth.middleware");

// LMS students booking a seat at a physical mock exam. Same flow as the
// website's public booking routes, but every booking is tied to the student's
// account and they can only see their own. Mounted at /api/student-mock-exams.
const router = express.Router();

router.use(authenticateToken, requireStudent);

// GET /api/student-mock-exams - upcoming exams plus the student's confirmed bookings
router.get("/", mockExamController.listStudentExams);

// POST /api/student-mock-exams/:mockExamId/bookings - the registration form
router.post("/:mockExamId/bookings", mockExamController.createStudentBooking);

// GET /api/student-mock-exams/bookings/:reference - one of the student's bookings
router.get("/bookings/:reference", mockExamController.getStudentBooking);

// POST /api/student-mock-exams/bookings/:reference/checkout - start payment ({ returnUrl })
router.post("/bookings/:reference/checkout", mockExamController.startStudentCheckout);

// POST /api/student-mock-exams/bookings/:reference/verify - confirm payment after returning
router.post("/bookings/:reference/verify", mockExamController.verifyStudentBooking);

module.exports = router;
