const express = require("express");
const cors = require("cors");
const courseRoutes = require("./routes/course.route");
const paymentRoute = require("./routes/payment.route");
const paymentSlipRoutes = require("./routes/paymentSlip.route");
const discountRoute = require("./routes/discount.route");
const batchRoutes = require("./routes/batch.route");
const materialRoutes = require("./routes/material.route");
const studentRoutes = require("./routes/student.route");
const authRoutes = require("./routes/auth.route");
const recordingsRoutes = require("./routes/recordings.routes");
const questionBankRoutes = require("./routes/Questionbank.routes");
const quizzesRoutes = require("./routes/quizzes.routes");
const bulkQuestionUploadRoutes = require("./routes/bulkQuestionUpload.routes");
const practiceQuestionsRoutes = require("./routes/practiceQuestions.routes");
const studentQuizzesRoutes = require("./routes/studentQuizzes.routes");
const studentRecordingsRoutes = require("./routes/studentRecordings.routes");
const announcementRoutes = require("./routes/announcement.routes");
const studentAnnouncementsRoutes = require("./routes/studentAnnouncements.routes");
const studentMaterialsRoutes = require("./routes/studentMaterials.routes");
const analyticsRoutes = require("./routes/analytics.routes");
const healthRoutes = require("./routes/health.route");
const adminRoutes = require("./routes/admin.route");
const sessionRoutes = require("./routes/session.route");
const examRoutes = require("./routes/exam.route");
const coursesRoutes = require("./routes/courses.routes");
const batchesRoutes = require("./routes/batches.routes");
const feedbackRoutes = require("./routes/feedback.route");
const publicRoutes = require("./routes/public.route");
const workshopRoutes = require("./routes/workshop.routes");
const studentWorkshopsRoutes = require("./routes/studentWorkshops.routes");
const courseRegistrationRoutes = require("./routes/courseRegistration.routes");
const websiteAccountRoutes = require("./routes/websiteAccount.routes");
const liveClassroomRoutes = require("./routes/liveClassroom.routes");
const liveAdminRoutes = require("./routes/liveAdmin.routes");
const courseBundleRoutes = require("./routes/courseBundle.routes");
const lecturerPayRoutes = require("./routes/lecturerPay.routes");
// Practice tests built from the question bank (Practice Questions), not the removed bookable mock exams
const studentMockExamsRoutes = require("./routes/studentMockExams.routes");
const registrationSlipRoutes = require("./routes/registrationSlip.routes");
const unpaidRegistrationRoutes = require("./routes/unpaidRegistration.routes");
const duesRoutes = require("./routes/dues.routes");
const lecturerPortalRoutes = require("./routes/lecturerPortal.routes");
const filesRoutes = require("./routes/files.route");
const streamRoutes = require("./routes/stream.routes");


const app = express();

app.use(cors());
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

app.get("/", (req, res) => {
  res.json({ success: true, data: { service: "MedLMS API", url: process.env.API_URL }, message: "API is running" });
});

// API Routes
// No-login routes (public free-courses page). Mounted ahead of the routers
// mounted on bare "/api", so none of their middleware runs on these paths.
app.use("/api/public", publicRoutes);
app.use("/api/files", filesRoutes);
app.use("/api/stream", streamRoutes);
// Workshops, website course registrations and their bank slips (mounted ahead of adminRoutes)
app.use("/api/admin/workshops", workshopRoutes);
app.use("/api/student-workshops", studentWorkshopsRoutes);
app.use("/api/admin/course-registrations", courseRegistrationRoutes.adminRouter);
app.use("/api/website/course-registrations", courseRegistrationRoutes.websiteRouter);
app.use("/api/website/users", websiteAccountRoutes);
app.use("/api/admin/bundles", courseBundleRoutes);
app.use("/api/admin/live", liveAdminRoutes);
app.use("/api/admin/lecturer-pay", lecturerPayRoutes);
app.use("/api/admin/registration-slips", registrationSlipRoutes);
app.use("/api/admin/unpaid-registrations", unpaidRegistrationRoutes);
app.use("/api/admin/dues", duesRoutes);
app.use("/api/live", liveClassroomRoutes);
app.use("/api/lecturer", lecturerPortalRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/courses", courseRoutes);
app.use("/api/payments", paymentRoute);
app.use("/api/payment-slips", paymentSlipRoutes);
app.use("/api/discount-offers", discountRoute);
app.use("/api/batches", batchRoutes);
app.use("/api/materials", materialRoutes);
app.use("/api/announcements", announcementRoutes);
// Must precede studentRoutes: that router declares GET /:id, which would
// otherwise capture "/announcements" before this router is reached.
app.use("/api/health", healthRoutes);
app.use("/api/students", studentAnnouncementsRoutes);
app.use("/api/students", studentMaterialsRoutes);
app.use("/api/students", studentRoutes);
app.use("/api/recordings", recordingsRoutes);
app.use("/api", questionBankRoutes);
app.use("/api/quizzes", quizzesRoutes);
app.use("/api", bulkQuestionUploadRoutes);
app.use("/api", practiceQuestionsRoutes);
app.use("/api/students", studentQuizzesRoutes);
app.use("/api/students", studentRecordingsRoutes);
app.use("/api/student-portal", studentRecordingsRoutes);
app.use("/api", studentMockExamsRoutes);
app.use("/api", analyticsRoutes);
app.use("/api", coursesRoutes);
app.use("/api/batches-list", batchesRoutes);
app.use("/api/sessions", sessionRoutes);
app.use("/api/exams", examRoutes);
app.use("/api/feedback", feedbackRoutes);

// Global Error Handling Middleware
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({
      success: false,
      status: "fail",
      message: "Invalid JSON format in request body",
    });
  }

  const statusCode = err.statusCode || err.status || 500;
  const status = err.status && typeof err.status === "string" ? err.status : (statusCode >= 500 ? "error" : "fail");

  const response = {
    success: false,
    status,
    message: err.message || "Internal Server Error",
  };

  if (process.env.NODE_ENV === "development" && statusCode === 500) {
    response.stack = err.stack;
  }

  if (statusCode === 500) {
    console.error(`[Internal Error] 500: ${err.message}`, err.stack);
  } else {
    console.warn(`[Client Warning] ${statusCode}: ${err.message}`);
  }

  res.status(statusCode).json(response);
});

module.exports = app;
