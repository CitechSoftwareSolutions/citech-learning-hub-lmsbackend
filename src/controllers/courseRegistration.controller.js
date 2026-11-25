const courseRegistrationService = require("../services/courseRegistration.service");

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (error) {
    next(error);
  }
};

// ── Public: /api/public/course-registrations ────────────────────────────────

const createRegistration = handle(async (req, res) => {
  const data = await courseRegistrationService.createRegistration(req.body, {
    websiteUserId: req.body?.websiteUserId || null,
  });
  res.status(201).json({ success: true, message: "Registration saved", data });
});

const getRegistration = handle(async (req, res) => {
  const data = await courseRegistrationService.getRegistration(req.params.reference);
  res.status(200).json({ success: true, message: "Registration retrieved", data });
});

const startCheckout = handle(async (req, res) => {
  const data = await courseRegistrationService.startCheckout(req.params.reference, req.body);
  if (data.priceChanged) {
    const cheaper = data.registration.amount < data.previousAmount;
    return res.status(409).json({
      success: false,
      message: cheaper
        ? "Good news: a lower price now applies to this course. Please review the new amount and continue."
        : "The limited-time offer for this course has ended, so the current price applies. Please review the new amount before paying.",
      priceChanged: true,
      previousAmount: data.previousAmount,
      data: data.registration,
    });
  }
  res.status(200).json({ success: true, message: "Checkout session created", data });
});

const verifyRegistration = handle(async (req, res) => {
  const data = await courseRegistrationService.verifyRegistration(req.params.reference);
  res.status(200).json({ success: true, message: "Registration status checked", data });
});

// ── Website (shared secret): /api/website/course-registrations ──────────────

const listPaidForWebsiteUser = handle(async (req, res) => {
  const data = await courseRegistrationService.listPaidForWebsiteUser(req.query.websiteUserId);
  res.status(200).json({ success: true, message: "Paid registrations retrieved", count: data.length, data });
});

// ── Admin: /api/admin/course-registrations ──────────────────────────────────

const listForAdmin = handle(async (req, res) => {
  const { items, pagination } = await courseRegistrationService.listForAdmin(req.query);
  res.status(200).json({ success: true, message: "Registrations retrieved", data: items, pagination });
});

module.exports = {
  createRegistration,
  getRegistration,
  startCheckout,
  verifyRegistration,
  listPaidForWebsiteUser,
  listForAdmin,
};
