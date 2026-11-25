const prisma = require("../config/db");

class DiscountRepository {
  async create(data) {
    return prisma.discountOffer.create({
      data: {
        name: data.name,
        courseId: data.courseId ? parseInt(data.courseId, 10) : null,
        triggerType: data.triggerType,
        valueType: data.valueType,
        value: parseFloat(data.value),
        maxDiscount: data.maxDiscount !== undefined && data.maxDiscount !== null ? parseFloat(data.maxDiscount) : null,
        validFrom: data.validFrom ? new Date(data.validFrom) : null,
        validTo: data.validTo ? new Date(data.validTo) : null,
        status: data.status || "ACTIVE",
        createdBy: parseInt(data.createdBy, 10),
      },
    });
  }

  async findById(id) {
    return prisma.discountOffer.findUnique({
      where: { id },
    });
  }

  async list(filters = {}) {
    const where = {};
    
    if (filters.courseId !== undefined) {
      where.courseId = filters.courseId === null || filters.courseId === "null" 
        ? null 
        : parseInt(filters.courseId, 10);
    }
    
    if (filters.triggerType) {
      where.triggerType = filters.triggerType;
    }
    
    if (filters.status) {
      where.status = filters.status;
    }

    return prisma.discountOffer.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });
  }

  async update(id, data) {
    const updateData = {};
    
    if (data.name !== undefined) updateData.name = data.name;
    if (data.courseId !== undefined) {
      updateData.courseId = data.courseId ? parseInt(data.courseId, 10) : null;
    }
    if (data.triggerType !== undefined) updateData.triggerType = data.triggerType;
    if (data.valueType !== undefined) updateData.valueType = data.valueType;
    if (data.value !== undefined) updateData.value = parseFloat(data.value);
    if (data.maxDiscount !== undefined) {
      updateData.maxDiscount = data.maxDiscount !== null ? parseFloat(data.maxDiscount) : null;
    }
    if (data.validFrom !== undefined) {
      updateData.validFrom = data.validFrom ? new Date(data.validFrom) : null;
    }
    if (data.validTo !== undefined) {
      updateData.validTo = data.validTo ? new Date(data.validTo) : null;
    }
    if (data.status !== undefined) updateData.status = data.status;

    return prisma.discountOffer.update({
      where: { id },
      data: updateData,
    });
  }

  async delete(id) {
    return prisma.discountOffer.delete({
      where: { id },
    });
  }

  async findActive({ courseId, triggerType, asOfDate }) {
    const referenceDate = asOfDate ? new Date(asOfDate) : new Date();
    
    const parsedCourseId = courseId ? parseInt(courseId, 10) : null;

    const where = {
      status: "ACTIVE",
      triggerType,
      OR: [
        { validFrom: null, validTo: null },
        {
          validFrom: { lte: referenceDate },
          validTo: { gte: referenceDate },
        },
      ],
    };

    if (parsedCourseId) {
      where.courseId = { in: [parsedCourseId, null] };
    } else {
      where.courseId = null;
    }

    const offers = await prisma.discountOffer.findMany({
      where,
    });

    if (parsedCourseId) {
      const courseSpecific = offers.filter(o => o.courseId === parsedCourseId);
      if (courseSpecific.length > 0) {
        return courseSpecific;
      }
    }

    return offers.filter(o => o.courseId === null);
  }
}

module.exports = new DiscountRepository();
