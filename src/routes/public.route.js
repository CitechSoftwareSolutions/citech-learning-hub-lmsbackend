const express = require("express");
const freeCourseController = require("../controllers/freeCourse.controller");
const mockExamController = require("../controllers/mockExam.controller");
const publicCourseController = require("../controllers/publicCourse.controller");
const courseRegistrationController = require("../controllers/courseRegistration.controller");
const workshopController = require("../controllers/workshop.controller");
const eventPassController = require("../controllers/eventPass.controller");

// Routes reachable WITHOUT signing in. Everything here must return only data an
// anonymous visitor may see.
const router = express.Router();

// GET /api/public/courses - every active course, paid and free (public catalogue)
router.get("/courses", publicCourseController.listPublicCourses);

// GET /api/public/courses/:courseId - one active course
router.get("/courses/:courseId", publicCourseController.getPublicCourse);

// GET /api/public/free-courses - every active free course
router.get("/free-courses", freeCourseController.listPublicFreeCourses);

// GET /api/public/free-courses/:courseId - one active free course
router.get("/free-courses/:courseId", freeCourseController.getPublicFreeCourse);

// GET /api/public/courses/:courseId/cover - redirects to the course's cover image
router.get("/courses/:courseId/cover", freeCourseController.redirectToCover);

// GET /api/public/mock-exams - published upcoming mock exams with available slots
router.get("/mock-exams", mockExamController.listPublicExams);

// GET /api/public/mock-exams/:mockExamId - one published mock exam
router.get("/mock-exams/:mockExamId", mockExamController.getPublicExam);

// GET /api/public/mock-exams/:mockExamId/poster - redirects to the exam's poster image
router.get("/mock-exams/:mockExamId/poster", mockExamController.redirectToPoster);

// POST /api/public/mock-exams/:mockExamId/bookings - the website's registration form
router.post("/mock-exams/:mockExamId/bookings", mockExamController.createPublicBooking);

// The booking reference is an unguessable UUID; it is the only key a website
// visitor holds for their booking.
// GET /api/public/mock-exam-bookings/:reference
router.get("/mock-exam-bookings/:reference", mockExamController.getPublicBooking);

// POST /api/public/mock-exam-bookings/:reference/checkout - start payment ({ returnUrl })
router.post("/mock-exam-bookings/:reference/checkout", mockExamController.startPublicCheckout);

// POST /api/public/mock-exam-bookings/:reference/resend-pass - email the guest their session link again
router.post("/mock-exam-bookings/:reference/resend-pass", mockExamController.resendPublicPass);

// POST /api/public/mock-exam-bookings/:reference/verify - confirm payment after returning
router.post("/mock-exam-bookings/:reference/verify", mockExamController.verifyPublicBooking);

// Workshops. Same flow as the mock exams: list, register, pay, confirm.
// GET /api/public/workshops - published upcoming workshops with available seats
router.get("/workshops", workshopController.listPublicWorkshops);

// GET /api/public/workshops/:workshopId - one published workshop
router.get("/workshops/:workshopId", workshopController.getPublicWorkshop);

// GET /api/public/workshops/:workshopId/poster - redirects to the workshop's poster image
router.get("/workshops/:workshopId/poster", workshopController.redirectToPoster);

// POST /api/public/workshops/:workshopId/bookings - the website's registration form
router.post("/workshops/:workshopId/bookings", workshopController.createPublicBooking);

// GET /api/public/workshop-bookings/:reference
router.get("/workshop-bookings/:reference", workshopController.getPublicBooking);

// POST /api/public/workshop-bookings/:reference/checkout - start payment ({ returnUrl })
router.post("/workshop-bookings/:reference/checkout", workshopController.startPublicCheckout);

// POST /api/public/workshop-bookings/:reference/resend-pass - email the guest their session link again
router.post("/workshop-bookings/:reference/resend-pass", workshopController.resendPublicPass);

// POST /api/public/workshop-bookings/:reference/verify - confirm payment after returning
router.post("/workshop-bookings/:reference/verify", workshopController.verifyPublicBooking);

// A guest's personal link to one online session (workshop or mock exam). The token is the
// guest's identity for that session only: it opens nothing else and stops after the session.
// GET /api/public/event-pass/:token
router.get("/event-pass/:token", eventPassController.getPublicPass);

// An online mock exam, taken through the same link: start (or resume), save an answer, hand in, result
router.post("/event-pass/:token/exam/start", eventPassController.startExam);
router.post("/event-pass/:token/exam/answer", eventPassController.saveAnswer);
router.post("/event-pass/:token/exam/submit", eventPassController.submitExam);
router.get("/event-pass/:token/exam/result", eventPassController.getExamResult);

// Course registrations made on the public website. Like mock exam bookings, a
// registration is reached only by its unguessable reference, and payment is
// confirmed with the gateway before any LMS account or enrollment is created.
// POST /api/public/course-registrations - the website's registration form
router.post("/course-registrations", courseRegistrationController.createRegistration);

// GET /api/public/course-registrations/:reference
router.get("/course-registrations/:reference", courseRegistrationController.getRegistration);

// POST /api/public/course-registrations/:reference/checkout - start payment ({ returnUrl })
router.post("/course-registrations/:reference/checkout", courseRegistrationController.startCheckout);

// POST /api/public/course-registrations/:reference/verify - confirm payment after returning
router.post("/course-registrations/:reference/verify", courseRegistrationController.verifyRegistration);

module.exports = router;
