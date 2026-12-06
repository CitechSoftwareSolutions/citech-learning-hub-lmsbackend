const prisma = require("../config/db");

const OFFER_INCLUDE = {
  prices: { orderBy: [{ format: "asc" }, { mode: "asc" }] },
  _count: { select: { enrollments: true } },
};

/** The course fields the offer rules need */
async function findCourseForOffers(courseId, db = prisma) {
  return db.course.findUnique({
    where: { courseId },
    select: {
      courseId: true,
      courseName: true,
      isFree: true,
      isFeatured: true,
      featuredAt: true,
      currencyCode: true,
      price: true,
      deliveryOptions: { select: { format: true, mode: true, price: true, isActive: true } },
    },
  });
}

async function listOffers(courseId, db = prisma) {
  return db.courseOffer.findMany({
    where: { courseId },
    include: OFFER_INCLUDE,
    orderBy: { startsAt: "desc" },
  });
}

async function findOffer(courseId, offerId, db = prisma) {
  return db.courseOffer.findFirst({
    where: { offerId, courseId },
    include: OFFER_INCLUDE,
  });
}

/**
 * Offers of the course whose window overlaps [startsAt, endsAt), ignoring cancelled ones.
 * @param {number} [excludeOfferId] the offer being edited
 */
async function findOverlappingOffers(courseId, startsAt, endsAt, excludeOfferId = null, db = prisma) {
  return db.courseOffer.findMany({
    where: {
      courseId,
      cancelledAt: null,
      startsAt: { lt: endsAt },
      endsAt: { gt: startsAt },
      ...(excludeOfferId ? { offerId: { not: excludeOfferId } } : {}),
    },
    select: { offerId: true, label: true, startsAt: true, endsAt: true },
  });
}

/**
 * Run `fn(tx)` in a transaction holding a row lock on the course, so two admins saving
 * offers for the same course at once cannot both pass the overlap check.
 */
async function withCourseLock(courseId, fn) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT course_id FROM courses WHERE course_id = ${courseId} FOR UPDATE`;
    return fn(tx);
  });
}

async function createOffer({ courseId, label, startsAt, endsAt, createdBy, prices, offerType, seatLimit, fullPaymentOnly }, db = prisma) {
  return db.courseOffer.create({
    data: {
      courseId,
      label,
      startsAt,
      endsAt,
      offerType: offerType || "EARLY_BIRD",
      seatLimit: seatLimit ?? null,
      fullPaymentOnly: fullPaymentOnly !== false,
      createdBy: createdBy || null,
      prices: { create: prices },
    },
    include: OFFER_INCLUDE,
  });
}

/** Update an offer; when `prices` is given the offer's prices are replaced */
async function updateOffer(offerId, { prices, ...fields }, db = prisma) {
  if (prices) {
    await db.courseOfferPrice.deleteMany({ where: { offerId } });
    await db.courseOfferPrice.createMany({ data: prices.map((p) => ({ ...p, offerId })) });
  }
  return db.courseOffer.update({
    where: { offerId },
    data: fields,
    include: OFFER_INCLUDE,
  });
}

/** Seats taken per offer: enrollments that paid at the offer price (their price is locked) */
async function countSeatsTaken(offerIds, db = prisma) {
  if (!offerIds.length) return new Map();
  const rows = await db.enrollment.groupBy({
    by: ["courseOfferId"],
    where: { courseOfferId: { in: offerIds }, priceLockedAt: { not: null } },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.courseOfferId, r._count._all]));
}

async function deleteOffer(offerId, db = prisma) {
  return db.courseOffer.delete({ where: { offerId } });
}

async function setFeatured(courseId, { isFeatured, featuredAt }, db = prisma) {
  return db.course.update({
    where: { courseId },
    data: { isFeatured, featuredAt },
    select: { courseId: true, courseName: true, isFeatured: true, featuredAt: true },
  });
}

module.exports = {
  findCourseForOffers,
  listOffers,
  findOffer,
  findOverlappingOffers,
  withCourseLock,
  createOffer,
  updateOffer,
  countSeatsTaken,
  deleteOffer,
  setFeatured,
};
