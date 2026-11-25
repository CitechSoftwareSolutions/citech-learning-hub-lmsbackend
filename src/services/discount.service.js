const discountRepository = require("../repositories/discount.repository");
const { BadRequestError } = require("../utils/errors");

class DiscountService {
  validateOffer(data) {
    if (!data.name || typeof data.name !== "string" || data.name.trim() === "") {
      throw new BadRequestError("Offer name is required");
    }

    if (data.triggerType !== "FULL_PAYMENT" && data.triggerType !== "SEASONAL") {
      throw new BadRequestError("Invalid triggerType. Allowed: FULL_PAYMENT, SEASONAL");
    }

    if (data.valueType !== "FIXED" && data.valueType !== "PERCENTAGE") {
      throw new BadRequestError("Invalid valueType. Allowed: FIXED, PERCENTAGE");
    }

    const value = parseFloat(data.value);
    if (isNaN(value) || value <= 0) {
      throw new BadRequestError("Discount value must be a positive number");
    }

    if (data.valueType === "PERCENTAGE" && value > 100) {
      throw new BadRequestError("Percentage discount value cannot exceed 100%");
    }

    if (data.maxDiscount !== undefined && data.maxDiscount !== null) {
      const maxDiscount = parseFloat(data.maxDiscount);
      if (isNaN(maxDiscount) || maxDiscount < 0) {
        throw new BadRequestError("maxDiscount must be a non-negative number");
      }
    }

    if (data.triggerType === "SEASONAL") {
      if (!data.validFrom || !data.validTo) {
        throw new BadRequestError("SEASONAL discounts require both validFrom and validTo dates");
      }
    }

    if (data.validFrom && data.validTo) {
      const from = new Date(data.validFrom);
      const to = new Date(data.validTo);
      if (isNaN(from.getTime()) || isNaN(to.getTime())) {
        throw new BadRequestError("Invalid date format for validFrom or validTo");
      }
      if (from > to) {
        throw new BadRequestError("validFrom date must be less than or equal to validTo date");
      }
    }
  }

  formatOffer(offer) {
    if (!offer) return null;
    return {
      id: offer.id,
      name: offer.name,
      courseId: offer.courseId,
      triggerType: offer.triggerType,
      valueType: offer.valueType,
      value: parseFloat(offer.value),
      maxDiscount: offer.maxDiscount ? parseFloat(offer.maxDiscount) : null,
      validFrom: offer.validFrom,
      validTo: offer.validTo,
      status: offer.status,
      createdBy: offer.createdBy,
      createdAt: offer.createdAt,
      updatedAt: offer.updatedAt,
    };
  }

  async createDiscountOffer(data) {
    this.validateOffer(data);
    const offer = await discountRepository.create(data);
    return this.formatOffer(offer);
  }

  async getDiscountOfferById(id) {
    const offer = await discountRepository.findById(id);
    return this.formatOffer(offer);
  }

  async getDiscountOffers(filters) {
    const offers = await discountRepository.list(filters);
    return offers.map(o => this.formatOffer(o));
  }

  async updateDiscountOffer(id, data) {
    const existing = await discountRepository.findById(id);
    if (!existing) {
      throw new BadRequestError(`Discount offer with ID ${id} not found`);
    }
    
    // Merge existing details with updates to validate the resulting offer
    const merged = {
      ...existing,
      ...data,
    };
    this.validateOffer(merged);

    const offer = await discountRepository.update(id, data);
    return this.formatOffer(offer);
  }

  async deleteDiscountOffer(id) {
    const existing = await discountRepository.findById(id);
    if (!existing) {
      throw new BadRequestError(`Discount offer with ID ${id} not found`);
    }
    await discountRepository.delete(id);
    return { id, message: "Discount offer deleted successfully" };
  }

  async getActiveOffers(courseId) {
    const asOfDate = new Date();
    const activeFullPayment = await discountRepository.findActive({ courseId, triggerType: "FULL_PAYMENT", asOfDate });
    const activeSeasonal = await discountRepository.findActive({ courseId, triggerType: "SEASONAL", asOfDate });
    return [...activeFullPayment, ...activeSeasonal].map(o => this.formatOffer(o));
  }

  calculateDiscountAmount(offer, amount) {
    const val = parseFloat(offer.value);
    let discount = 0;
    
    if (offer.valueType === "FIXED") {
      discount = val;
    } else if (offer.valueType === "PERCENTAGE") {
      discount = amount * (val / 100);
      if (offer.maxDiscount) {
        const maxD = parseFloat(offer.maxDiscount);
        if (discount > maxD) {
          discount = maxD;
        }
      }
    }
    
    return Math.min(discount, amount);
  }

  resolveOverlappingDiscounts(fullPaymentResult, seasonalResult) {
    if (!fullPaymentResult && !seasonalResult) return null;
    if (!fullPaymentResult) return seasonalResult;
    if (!seasonalResult) return fullPaymentResult;

    // Pick the larger discount (larger by default)
    if (fullPaymentResult.discountAmount >= seasonalResult.discountAmount) {
      return fullPaymentResult;
    } else {
      return seasonalResult;
    }
  }

  async resolveDiscountsForPayment({ courseId, numInstallments, registeredAt, paymentAmount }) {
    const parsedAmount = parseFloat(paymentAmount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      return null;
    }

    // 1. Fetch active FULL_PAYMENT offers if paying in full
    let fullPaymentOffers = [];
    if (numInstallments === 1) {
      fullPaymentOffers = await discountRepository.findActive({
        courseId,
        triggerType: "FULL_PAYMENT",
        asOfDate: new Date(),
      });
    }

    // 2. Fetch active SEASONAL offers based on student's registration date
    const seasonalOffers = await discountRepository.findActive({
      courseId,
      triggerType: "SEASONAL",
      asOfDate: registeredAt ? new Date(registeredAt) : new Date(),
    });

    // 3. Find the best FULL_PAYMENT discount
    let bestFullPayment = null;
    let maxFullPaymentDiscount = 0;
    for (const offer of fullPaymentOffers) {
      const discount = this.calculateDiscountAmount(offer, parsedAmount);
      if (discount > maxFullPaymentDiscount) {
        maxFullPaymentDiscount = discount;
        bestFullPayment = { offer, discountAmount: discount };
      }
    }

    // 4. Find the best SEASONAL discount
    let bestSeasonal = null;
    let maxSeasonalDiscount = 0;
    for (const offer of seasonalOffers) {
      const discount = this.calculateDiscountAmount(offer, parsedAmount);
      if (discount > maxSeasonalDiscount) {
        maxSeasonalDiscount = discount;
        bestSeasonal = { offer, discountAmount: discount };
      }
    }

    // 5. Resolve overlap (picks larger discount)
    const resolved = this.resolveOverlappingDiscounts(bestFullPayment, bestSeasonal);
    
    if (!resolved || resolved.discountAmount <= 0) {
      return null;
    }

    return {
      discountOffer: this.formatOffer(resolved.offer),
      discountAmount: parseFloat(resolved.discountAmount.toFixed(2)),
    };
  }
}

module.exports = new DiscountService();
