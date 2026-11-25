const discountService = require("../services/discount.service");

class DiscountController {
  async createDiscountOffer(req, res, next) {
    try {
      const createdBy = req.user?.userId || req.user?.id || 1;
      const result = await discountService.createDiscountOffer({
        ...req.body,
        createdBy,
      });

      return res.status(201).json({
        status: "success",
        message: "Discount offer created successfully",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  async getDiscountOffers(req, res, next) {
    try {
      const result = await discountService.getDiscountOffers(req.query);

      return res.status(200).json({
        status: "success",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  async getDiscountOfferById(req, res, next) {
    try {
      const { id } = req.params;
      const result = await discountService.getDiscountOfferById(id);

      if (!result) {
        return res.status(404).json({
          status: "fail",
          message: `Discount offer with ID ${id} not found`,
        });
      }

      return res.status(200).json({
        status: "success",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  async updateDiscountOffer(req, res, next) {
    try {
      const { id } = req.params;
      const result = await discountService.updateDiscountOffer(id, req.body);

      return res.status(200).json({
        status: "success",
        message: "Discount offer updated successfully",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  async deleteDiscountOffer(req, res, next) {
    try {
      const { id } = req.params;
      const result = await discountService.deleteDiscountOffer(id);

      return res.status(200).json({
        status: "success",
        message: result.message,
        data: { id: result.id },
      });
    } catch (error) {
      next(error);
    }
  }

  async getActiveDiscountOffers(req, res, next) {
    try {
      const { courseId } = req.query;
      if (!courseId) {
        return res.status(400).json({
          status: "fail",
          message: "courseId query parameter is required",
        });
      }

      const result = await discountService.getActiveOffers(courseId);

      return res.status(200).json({
        status: "success",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new DiscountController();
