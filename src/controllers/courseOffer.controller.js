const courseOfferService = require("../services/courseOffer.service");

// Errors carry a statusCode and are rendered by the global error handler in app.js.

/** PATCH /api/courses/:courseId/featured (admin) */
async function setFeatured(req, res, next) {
  try {
    const data = await courseOfferService.setFeatured(req.params.courseId, req.body);
    const message = data.isFeatured ? "Course is now featured" : "Course is no longer featured";
    return res.status(200).json({ success: true, message, data });
  } catch (error) {
    return next(error);
  }
}

/** GET /api/courses/:courseId/offers (admin) */
async function listOffers(req, res, next) {
  try {
    const data = await courseOfferService.listOffers(req.params.courseId);
    return res.status(200).json({ success: true, message: "Offers retrieved", count: data.length, data });
  } catch (error) {
    return next(error);
  }
}

/** POST /api/courses/:courseId/offers (admin) */
async function createOffer(req, res, next) {
  try {
    const data = await courseOfferService.createOffer(req.params.courseId, req.body, req.user?.userId);
    return res.status(201).json({ success: true, message: "Offer created", data });
  } catch (error) {
    return next(error);
  }
}

/** PATCH /api/courses/:courseId/offers/:offerId (admin) */
async function updateOffer(req, res, next) {
  try {
    const data = await courseOfferService.updateOffer(req.params.courseId, req.params.offerId, req.body);
    return res.status(200).json({ success: true, message: "Offer updated", data });
  } catch (error) {
    return next(error);
  }
}

/** POST /api/courses/:courseId/offers/:offerId/end (admin) */
async function endOffer(req, res, next) {
  try {
    const data = await courseOfferService.endOffer(req.params.courseId, req.params.offerId);
    return res.status(200).json({ success: true, message: "Offer ended", data });
  } catch (error) {
    return next(error);
  }
}

/** DELETE /api/courses/:courseId/offers/:offerId (admin, scheduled offers only) */
async function deleteOffer(req, res, next) {
  try {
    const data = await courseOfferService.deleteOffer(req.params.courseId, req.params.offerId);
    return res.status(200).json({ success: true, message: "Offer deleted", data });
  } catch (error) {
    return next(error);
  }
}

/** POST /api/courses/:courseId/offers/:offerId/reuse (admin) */
async function reuseOffer(req, res, next) {
  try {
    const data = await courseOfferService.reuseOffer(req.params.courseId, req.params.offerId, req.body, req.user?.userId);
    return res.status(201).json({ success: true, message: "Offer created from the earlier one", data });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  reuseOffer, setFeatured, listOffers, createOffer, updateOffer, endOffer, deleteOffer };
