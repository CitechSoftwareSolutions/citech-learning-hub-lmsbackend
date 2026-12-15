const express = require("express");
const freeCourseController = require("../controllers/freeCourse.controller");
const publicCourseController = require("../controllers/publicCourse.controller");
const courseRegistrationController = require("../controllers/courseRegistration.controller");
const workshopController = require("../controllers/workshop.controller");
const eventPassController = require("../controllers/eventPass.controller");
const liveClassroomController = require("../controllers/liveClassroom.controller");
const registrationSlipController = require("../controllers/registrationSlip.controller");
const courseBundleController = require("../controllers/courseBundle.controller");
const { handleSlipUpload } = require("../middleware/uploadSlip");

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

// Workshops: list, register, then (paid ones) pay by bank transfer and upload the slip.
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

// POST /api/public/workshop-bookings/:reference/slip - upload the bank slip (multipart "slip")
router.post("/workshop-bookings/:reference/slip", handleSlipUpload, registrationSlipController.uploadForWorkshopBooking);

// POST /api/public/workshop-bookings/:reference/resend-pass - email the guest their session link again
router.post("/workshop-bookings/:reference/resend-pass", workshopController.resendPublicPass);


// A guest's personal link to one online workshop session. The token is the
// guest's identity for that session only: it opens nothing else and stops after the session.
// GET /api/public/event-pass/:token
router.get("/event-pass/:token", eventPassController.getPublicPass);

// POST /api/public/free-courses/:courseId/sessions/:sessionId/join - join a free course's live class (no login)
router.post("/free-courses/:courseId/sessions/:sessionId/join", liveClassroomController.joinFreeCourseSession);

// POST /api/public/event-pass/:token/live-join - enter the live classroom of a paid workshop (website guest)
router.post("/event-pass/:token/live-join", liveClassroomController.joinWithPass);


// Course registrations made on the public website. A registration is reached only by its
// unguessable reference. Payment is by bank transfer: the slip is uploaded and an admin
// approves it before any LMS account or enrollment is created.
// POST /api/public/course-registrations - the website's registration form
router.post("/course-registrations", courseRegistrationController.createRegistration);

// GET /api/public/course-registrations/:reference
router.get("/course-registrations/:reference", courseRegistrationController.getRegistration);

// POST /api/public/course-registrations/:reference/slip - upload the bank slip (multipart "slip")
router.post("/course-registrations/:reference/slip", handleSlipUpload, registrationSlipController.uploadForRegistration);

// GET /api/public/bank-details - the academy's bank account for transfers
router.get("/bank-details", registrationSlipController.bankDetails);

// GET /api/public/bundles - bundle offers running now
router.get("/bundles", courseBundleController.listPublic);

// GET /api/public/bundles/:bundleId - one running bundle offer
router.get("/bundles/:bundleId", courseBundleController.getPublic);

// POST /api/public/bundles/:bundleId/registrations - register for every course of a bundle (pay by slip)
router.post("/bundles/:bundleId/registrations", courseBundleController.register);

module.exports = router;
