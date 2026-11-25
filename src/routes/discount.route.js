const express = require("express");
const discountController = require("../controllers/discount.controller");
const { authenticate, authorize } = require("../middleware/auth.middleware");

const router = express.Router();

// GET /active is accessible to both ADMIN and STUDENT
router.get("/active", authenticate, authorize("ADMIN", "STUDENT"), discountController.getActiveDiscountOffers);

// All other endpoints are ADMIN only
router.use(authenticate, authorize("ADMIN"));

router.post("/", discountController.createDiscountOffer);
router.get("/", discountController.getDiscountOffers);
router.get("/:id", discountController.getDiscountOfferById);
router.put("/:id", discountController.updateDiscountOffer);
router.delete("/:id", discountController.deleteDiscountOffer);

module.exports = router;
