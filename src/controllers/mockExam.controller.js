const mockExamService = require("../services/mockExam.service");
const onlineExamService = require("../services/onlineExam.service");
const { BadRequestError } = require("../utils/errors");

const idParam = (value, label) => {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new BadRequestError(`Invalid ${label}`);
  return id;
};

// Each handler forwards errors to the global error handler, which turns the
// service's AppErrors (400/404/409/502/503) into the standard JSON response.
const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (error) {
    next(error);
  }
};

const studentOptions = (req) => ({ studentId: req.user.studentId });

// ── Admin: /api/admin/mock-exams ──────────────────────────────────────────────────

const listExams = handle(async (req, res) => {
  const data = await mockExamService.listExams(req.query);
  res.status(200).json({ success: true, message: "Mock exams retrieved", count: data.length, data });
});

const getExam = handle(async (req, res) => {
  const data = await mockExamService.getExam(req.params.mockExamId);
  res.status(200).json({ success: true, message: "Mock exam retrieved", data });
});

const createExam = handle(async (req, res) => {
  const data = await mockExamService.createExam(req.body, req.user.userId);
  res.status(201).json({ success: true, message: "Mock exam created", data });
});

const updateExam = handle(async (req, res) => {
  const data = await mockExamService.updateExam(req.params.mockExamId, req.body);
  res.status(200).json({ success: true, message: "Mock exam updated", data });
});

const deleteExam = handle(async (req, res) => {
  const data = await mockExamService.deleteExam(req.params.mockExamId);
  res.status(200).json({ success: true, message: "Mock exam deleted", data });
});

const listBookings = handle(async (req, res) => {
  const data = await mockExamService.listBookings(req.params.mockExamId, req.query);
  res.status(200).json({ success: true, message: "Bookings retrieved", count: data.length, data });
});

const uploadPoster = handle(async (req, res) => {
  const data = await mockExamService.uploadPoster(req.params.mockExamId, req.file);
  res.status(200).json({ success: true, message: "Poster updated", data });
});

const removePoster = handle(async (req, res) => {
  const data = await mockExamService.removePoster(req.params.mockExamId);
  res.status(200).json({ success: true, message: "Poster removed", data });
});

const resendConfirmation = handle(async (req, res) => {
  const data = await mockExamService.resendConfirmation(req.params.mockExamId, req.params.bookingId);
  res.status(200).json({ success: true, message: "Confirmation email sent", data });
});

const sendPaymentLink = handle(async (req, res) => {
  const data = await mockExamService.sendPaymentLink(req.params.mockExamId, req.params.bookingId);
  res.status(200).json({ success: true, message: "Payment link sent", data });
});

// ── Admin: the online exam's question paper and results ─────────────────────

const getPaper = handle(async (req, res) => {
  const data = await onlineExamService.getPaper(idParam(req.params.mockExamId, "mock exam ID"));
  res.status(200).json({ success: true, message: "Question paper retrieved", data });
});

const generatePaper = handle(async (req, res) => {
  const data = await onlineExamService.generatePaper(idParam(req.params.mockExamId, "mock exam ID"), req.body);
  res.status(200).json({ success: true, message: "Question paper created", data });
});

const removePaperQuestion = handle(async (req, res) => {
  const data = await onlineExamService.removePaperQuestion(
    idParam(req.params.mockExamId, "mock exam ID"),
    idParam(req.params.questionId, "question ID")
  );
  res.status(200).json({ success: true, message: "Question removed from the paper", data });
});

const listResults = handle(async (req, res) => {
  const data = await onlineExamService.listResults(idParam(req.params.mockExamId, "mock exam ID"));
  res.status(200).json({ success: true, message: "Results retrieved", data });
});

const sendGroupLink = handle(async (req, res) => {
  const data = await mockExamService.sendGroupLink(req.params.mockExamId);
  res.status(200).json({ success: true, message: `WhatsApp group link sent to ${data.sent} of ${data.total} people`, data });
});

const deactivatePass = handle(async (req, res) => {
  const data = await mockExamService.deactivatePass(req.params.mockExamId, req.params.bookingId);
  res.status(200).json({ success: true, message: "Session link switched off", data });
});

const reactivatePass = handle(async (req, res) => {
  const data = await mockExamService.reactivatePass(req.params.mockExamId, req.params.bookingId);
  res.status(200).json({ success: true, message: "Session link switched on", data });
});

// ── Public: /api/public/mock-exams, /api/public/mock-exam-bookings ──────────

const listPublicExams = handle(async (req, res) => {
  const data = await mockExamService.listPublicExams();
  res.status(200).json({ success: true, message: "Mock exams retrieved", count: data.length, data });
});

const getPublicExam = handle(async (req, res) => {
  const data = await mockExamService.getPublicExam(req.params.mockExamId);
  res.status(200).json({ success: true, message: "Mock exam retrieved", data });
});

const redirectToPoster = handle(async (req, res) => {
  const url = await mockExamService.getPosterUrl(req.params.mockExamId);
  // Callers version the URL with the poster key, so a short cache is safe and
  // stays inside the signed URL's lifetime.
  res.set("Cache-Control", "public, max-age=120");
  res.redirect(302, url);
});

const createPublicBooking = handle(async (req, res) => {
  const data = await mockExamService.createBooking(req.params.mockExamId, req.body);
  res.status(201).json({ success: true, message: "Booking created", data });
});

const getPublicBooking = handle(async (req, res) => {
  const data = await mockExamService.getBooking(req.params.reference);
  res.status(200).json({ success: true, message: "Booking retrieved", data });
});

const startPublicCheckout = handle(async (req, res) => {
  const data = await mockExamService.startCheckout(req.params.reference, req.body);
  res.status(200).json({ success: true, message: "Checkout session created", data });
});

const verifyPublicBooking = handle(async (req, res) => {
  const data = await mockExamService.verifyBooking(req.params.reference);
  res.status(200).json({ success: true, message: "Booking status checked", data });
});

const resendPublicPass = handle(async (req, res) => {
  const data = await mockExamService.resendPassByReference(req.params.reference);
  res.status(200).json({ success: true, message: "Session link sent", data });
});

// ── LMS student: /api/student-mock-exams ────────────────────────────────────

const listStudentExams = handle(async (req, res) => {
  const data = await mockExamService.listStudentExams(req.user.studentId);
  res.status(200).json({ success: true, message: "Mock exams retrieved", data });
});

const createStudentBooking = handle(async (req, res) => {
  const data = await mockExamService.createBooking(req.params.mockExamId, req.body, studentOptions(req));
  res.status(201).json({ success: true, message: "Booking created", data });
});

const getStudentBooking = handle(async (req, res) => {
  const data = await mockExamService.getBooking(req.params.reference, studentOptions(req));
  res.status(200).json({ success: true, message: "Booking retrieved", data });
});

const startStudentCheckout = handle(async (req, res) => {
  const data = await mockExamService.startCheckout(req.params.reference, req.body, studentOptions(req));
  res.status(200).json({ success: true, message: "Checkout session created", data });
});

const verifyStudentBooking = handle(async (req, res) => {
  const data = await mockExamService.verifyBooking(req.params.reference, studentOptions(req));
  res.status(200).json({ success: true, message: "Booking status checked", data });
});

module.exports = {
  listExams,
  getExam,
  createExam,
  updateExam,
  deleteExam,
  listBookings,
  uploadPoster,
  removePoster,
  resendConfirmation,
  sendPaymentLink,
  sendGroupLink,
  getPaper,
  generatePaper,
  removePaperQuestion,
  listResults,
  deactivatePass,
  reactivatePass,
  resendPublicPass,
  listPublicExams,
  getPublicExam,
  redirectToPoster,
  createPublicBooking,
  getPublicBooking,
  startPublicCheckout,
  verifyPublicBooking,
  listStudentExams,
  createStudentBooking,
  getStudentBooking,
  startStudentCheckout,
  verifyStudentBooking,
};
