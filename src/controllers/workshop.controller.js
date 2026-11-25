const workshopService = require("../services/workshop.service");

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

// ── Admin: /api/admin/workshops ──────────────────────────────────────────────────

const listWorkshops = handle(async (req, res) => {
  const data = await workshopService.listWorkshops(req.query);
  res.status(200).json({ success: true, message: "Workshops retrieved", count: data.length, data });
});

const getWorkshop = handle(async (req, res) => {
  const data = await workshopService.getWorkshop(req.params.workshopId);
  res.status(200).json({ success: true, message: "Workshop retrieved", data });
});

const createWorkshop = handle(async (req, res) => {
  const data = await workshopService.createWorkshop(req.body, req.user.userId);
  res.status(201).json({ success: true, message: "Workshop created", data });
});

const updateWorkshop = handle(async (req, res) => {
  const data = await workshopService.updateWorkshop(req.params.workshopId, req.body);
  res.status(200).json({ success: true, message: "Workshop updated", data });
});

const deleteWorkshop = handle(async (req, res) => {
  const data = await workshopService.deleteWorkshop(req.params.workshopId);
  res.status(200).json({ success: true, message: "Workshop deleted", data });
});

const listBookings = handle(async (req, res) => {
  const data = await workshopService.listBookings(req.params.workshopId, req.query);
  res.status(200).json({ success: true, message: "Bookings retrieved", count: data.length, data });
});

const uploadPoster = handle(async (req, res) => {
  const data = await workshopService.uploadPoster(req.params.workshopId, req.file);
  res.status(200).json({ success: true, message: "Poster updated", data });
});

const removePoster = handle(async (req, res) => {
  const data = await workshopService.removePoster(req.params.workshopId);
  res.status(200).json({ success: true, message: "Poster removed", data });
});

const resendConfirmation = handle(async (req, res) => {
  const data = await workshopService.resendConfirmation(req.params.workshopId, req.params.bookingId);
  res.status(200).json({ success: true, message: "Confirmation email sent", data });
});

const sendPaymentLink = handle(async (req, res) => {
  const data = await workshopService.sendPaymentLink(req.params.workshopId, req.params.bookingId);
  res.status(200).json({ success: true, message: "Payment link sent", data });
});

const sendGroupLink = handle(async (req, res) => {
  const data = await workshopService.sendGroupLink(req.params.workshopId);
  res.status(200).json({ success: true, message: `WhatsApp group link sent to ${data.sent} of ${data.total} people`, data });
});

const deactivatePass = handle(async (req, res) => {
  const data = await workshopService.deactivatePass(req.params.workshopId, req.params.bookingId);
  res.status(200).json({ success: true, message: "Session link switched off", data });
});

const reactivatePass = handle(async (req, res) => {
  const data = await workshopService.reactivatePass(req.params.workshopId, req.params.bookingId);
  res.status(200).json({ success: true, message: "Session link switched on", data });
});

// ── Public: /api/public/workshops, /api/public/workshop-bookings ──────────

const listPublicWorkshops = handle(async (req, res) => {
  const data = await workshopService.listPublicWorkshops();
  res.status(200).json({ success: true, message: "Workshops retrieved", count: data.length, data });
});

const getPublicWorkshop = handle(async (req, res) => {
  const data = await workshopService.getPublicWorkshop(req.params.workshopId);
  res.status(200).json({ success: true, message: "Workshop retrieved", data });
});

const redirectToPoster = handle(async (req, res) => {
  const url = await workshopService.getPosterUrl(req.params.workshopId);
  // Callers version the URL with the poster key, so a short cache is safe and
  // stays inside the signed URL's lifetime.
  res.set("Cache-Control", "public, max-age=120");
  res.redirect(302, url);
});

const createPublicBooking = handle(async (req, res) => {
  const data = await workshopService.createBooking(req.params.workshopId, req.body);
  res.status(201).json({ success: true, message: "Booking created", data });
});

const getPublicBooking = handle(async (req, res) => {
  const data = await workshopService.getBooking(req.params.reference);
  res.status(200).json({ success: true, message: "Booking retrieved", data });
});

const startPublicCheckout = handle(async (req, res) => {
  const data = await workshopService.startCheckout(req.params.reference, req.body);
  res.status(200).json({ success: true, message: "Checkout session created", data });
});

const verifyPublicBooking = handle(async (req, res) => {
  const data = await workshopService.verifyBooking(req.params.reference);
  res.status(200).json({ success: true, message: "Booking status checked", data });
});

const resendPublicPass = handle(async (req, res) => {
  const data = await workshopService.resendPassByReference(req.params.reference);
  res.status(200).json({ success: true, message: "Session link sent", data });
});

// ── LMS student: /api/student-workshops ────────────────────────────────────

const listStudentWorkshops = handle(async (req, res) => {
  const data = await workshopService.listStudentWorkshops(req.user.studentId);
  res.status(200).json({ success: true, message: "Workshops retrieved", data });
});

const createStudentBooking = handle(async (req, res) => {
  const data = await workshopService.createBooking(req.params.workshopId, req.body, studentOptions(req));
  res.status(201).json({ success: true, message: "Booking created", data });
});

const getStudentBooking = handle(async (req, res) => {
  const data = await workshopService.getBooking(req.params.reference, studentOptions(req));
  res.status(200).json({ success: true, message: "Booking retrieved", data });
});

const startStudentCheckout = handle(async (req, res) => {
  const data = await workshopService.startCheckout(req.params.reference, req.body, studentOptions(req));
  res.status(200).json({ success: true, message: "Checkout session created", data });
});

const verifyStudentBooking = handle(async (req, res) => {
  const data = await workshopService.verifyBooking(req.params.reference, studentOptions(req));
  res.status(200).json({ success: true, message: "Booking status checked", data });
});

module.exports = {
  listWorkshops,
  getWorkshop,
  createWorkshop,
  updateWorkshop,
  deleteWorkshop,
  listBookings,
  uploadPoster,
  removePoster,
  resendConfirmation,
  sendPaymentLink,
  sendGroupLink,
  deactivatePass,
  reactivatePass,
  resendPublicPass,
  listPublicWorkshops,
  getPublicWorkshop,
  redirectToPoster,
  createPublicBooking,
  getPublicBooking,
  startPublicCheckout,
  verifyPublicBooking,
  listStudentWorkshops,
  createStudentBooking,
  getStudentBooking,
  startStudentCheckout,
  verifyStudentBooking,
};
