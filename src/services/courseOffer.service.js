const courseOfferRepository = require("../repositories/courseOffer.repository");
const { BadRequestError, NotFoundError, ConflictError } = require("../utils/errors");

/**
 * Featured courses and limited-time offers (admin).
 *
 * An offer has a window [startsAt, endsAt) and an offer price per format x mode.
 * Its status is derived from the clock, never stored:
 *   SCHEDULED  starts in the future      -> anything can be edited, or it can be deleted
 *   RUNNING    inside its window         -> label, end date and prices can change, not the start.
 *                                           Students who already registered keep the price they got
 *                                           (each enrollment stores its own copy); new prices apply
 *                                           to registrations from then on
 *   ENDED      past endsAt or cancelled  -> read-only history
 * A course has at most one offer that is scheduled or running at a time.
 */

const FORMATS = ["ONLINE", "PHYSICAL"];
const MODES = ["INDIVIDUAL", "GROUP"];
const MONEY = /^\d+(\.\d{1,2})?$/;
const MAX_PRICE = 99999999.99; // Decimal(10, 2)
const MAX_OFFER_DAYS = 366;
const OFFER_TYPES = ["EARLY_BIRD", "SEAT_LIMITED"];
const LABEL_MAX = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

// ── Parsing helpers ─────────────────────────────────────────────────────────

function parseId(value, label) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestError(`Invalid ${label}`);
  return id;
}

function parseDateTime(value, label) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value.trim())) {
    throw new BadRequestError(`${label} must be a date and time (ISO 8601)`);
  }
  const date = new Date(value.trim());
  if (Number.isNaN(date.getTime())) throw new BadRequestError(`${label} is not a valid date`);
  return date;
}

function parseLabel(value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const text = String(value).trim();
  if (text.length > LABEL_MAX) throw new BadRequestError(`Offer label must be at most ${LABEL_MAX} characters`);
  return text;
}

function parseMoney(value, label) {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!MONEY.test(text)) throw new BadRequestError(`${label} must be a positive amount with at most 2 decimals`);
  const amount = Number(text);
  if (amount <= 0) throw new BadRequestError(`${label} must be greater than 0`);
  if (amount > MAX_PRICE) throw new BadRequestError(`${label} is too large`);
  return amount;
}

const optionLabel = (format, mode) =>
  `${format.charAt(0)}${format.slice(1).toLowerCase()} ${mode.charAt(0)}${mode.slice(1).toLowerCase()}`;

/**
 * Validate offer prices against the course's main prices.
 * @param {Array} prices         [{ format, mode, offerPrice }]
 * @param {Array} deliveryOptions the course's [{ format, mode, price, isActive }]
 * @returns {Array} [{ format, mode, offerPrice }] ready to store
 */
function parseOfferPrices(prices, deliveryOptions) {
  if (!Array.isArray(prices) || prices.length === 0) {
    throw new BadRequestError("Add an offer price for at least one format");
  }

  const seen = new Set();
  return prices.map((row) => {
    const format = String(row?.format || "").toUpperCase();
    const mode = String(row?.mode || "").toUpperCase();
    if (!FORMATS.includes(format) || !MODES.includes(mode)) {
      throw new BadRequestError("Each offer price needs a format (ONLINE/PHYSICAL) and a mode (INDIVIDUAL/GROUP)");
    }
    const key = `${format}_${mode}`;
    if (seen.has(key)) throw new BadRequestError(`${optionLabel(format, mode)} has more than one offer price`);
    seen.add(key);

    const option = (deliveryOptions || []).find((o) => o.format === format && o.mode === mode && o.isActive !== false);
    if (!option) {
      throw new BadRequestError(`${optionLabel(format, mode)} is not offered by this course, so it cannot have an offer price`);
    }

    const label = `${optionLabel(format, mode)} offer price`;
    const offerPrice = parseMoney(row.offerPrice, label);
    if (offerPrice >= Number(option.price)) {
      throw new BadRequestError(`${label} must be lower than the main price (${Number(option.price).toFixed(2)})`);
    }
    return { format, mode, offerPrice };
  });
}

/**
 * Validate a new offer (create, or edit of a scheduled offer).
 * A start in the past means "start now".
 */
function parseOfferInput(body = {}, deliveryOptions, now = new Date()) {
  let startsAt = body.startsAt ? parseDateTime(body.startsAt, "Offer start") : now;
  if (startsAt < now) startsAt = now;

  const endsAt = parseDateTime(body.endsAt, "Offer end");
  if (endsAt <= startsAt) throw new BadRequestError("The offer must end after it starts");
  if (endsAt - startsAt > MAX_OFFER_DAYS * DAY_MS) {
    throw new BadRequestError(`An offer can run for at most ${MAX_OFFER_DAYS} days`);
  }

  return {
    label: parseLabel(body.label),
    startsAt,
    endsAt,
    prices: parseOfferPrices(body.prices, deliveryOptions),
    ...parseOfferKind(body),
  };
}

/**
 * The offer's category: EARLY_BIRD (runs until its end date) or SEAT_LIMITED (also stops once
 * seatLimit students have paid), and whether only students paying in full get it.
 */
function parseOfferKind(body = {}, current = null) {
  const offerType = body.offerType !== undefined ? String(body.offerType).toUpperCase() : current?.offerType || "EARLY_BIRD";
  if (!OFFER_TYPES.includes(offerType)) throw new BadRequestError("Offer type must be Early bird or Seat limited");
  let seatLimit = null;
  if (offerType === "SEAT_LIMITED") {
    const raw = body.seatLimit !== undefined ? body.seatLimit : current?.seatLimit;
    seatLimit = Number(raw);
    if (!Number.isInteger(seatLimit) || seatLimit < 1 || seatLimit > 10000) {
      throw new BadRequestError("Enter how many seats the offer has (1 to 10,000)");
    }
  }
  const fullPaymentOnly =
    body.fullPaymentOnly !== undefined ? body.fullPaymentOnly === true || body.fullPaymentOnly === "true" : current ? current.fullPaymentOnly !== false : true;
  return { offerType, seatLimit, fullPaymentOnly };
}

// ── Formatting ──────────────────────────────────────────────────────────────

function offerStatus(offer, now = new Date()) {
  if (offer.cancelledAt) return "ENDED";
  if (offer.offerType === "SEAT_LIMITED" && offer.seatLimit && (offer.seatsTaken ?? 0) >= offer.seatLimit && now >= offer.startsAt) {
    return "FULL";
  }
  if (now < offer.startsAt) return "SCHEDULED";
  if (now < offer.endsAt) return "RUNNING";
  return "ENDED";
}

function formatOffer(offer, course, now = new Date()) {
  const mainPrice = (format, mode) => {
    const option = (course?.deliveryOptions || []).find((o) => o.format === format && o.mode === mode);
    return option ? Number(option.price) : null;
  };

  return {
    offerId: offer.offerId,
    courseId: offer.courseId,
    label: offer.label,
    startsAt: offer.startsAt,
    endsAt: offer.endsAt,
    cancelledAt: offer.cancelledAt,
    status: offerStatus(offer, now),
    offerType: offer.offerType || "EARLY_BIRD",
    seatLimit: offer.seatLimit ?? null,
    seatsTaken: offer.seatsTaken ?? 0,
    fullPaymentOnly: offer.fullPaymentOnly !== false,
    enrollmentCount: offer._count?.enrollments ?? 0,
    createdAt: offer.createdAt,
    prices: (offer.prices || []).map((p) => {
      const listPrice = mainPrice(p.format, p.mode);
      const offerPrice = Number(p.offerPrice);
      return {
        format: p.format,
        mode: p.mode,
        offerPrice,
        listPrice,
        savingPercent: listPrice ? Math.round((1 - offerPrice / listPrice) * 100) : null,
      };
    }),
  };
}

// ── Shared checks ───────────────────────────────────────────────────────────

async function findCourseOrThrow(courseId, db) {
  const course = await courseOfferRepository.findCourseForOffers(courseId, db);
  if (!course) throw new NotFoundError("Course not found");
  return course;
}

function assertCanHaveOffers(course) {
  if (course.isFree) throw new BadRequestError("A free course cannot have a limited-time offer");
}

async function assertNoOverlap(courseId, startsAt, endsAt, excludeOfferId, db) {
  const clash = await courseOfferRepository.findOverlappingOffers(courseId, startsAt, endsAt, excludeOfferId, db);
  if (clash.length > 0) {
    const other = clash[0];
    throw new ConflictError(
      `This course already has an offer${other.label ? ` ("${other.label}")` : ""} from ` +
        `${other.startsAt.toISOString()} to ${other.endsAt.toISOString()}. Offers on one course cannot overlap`
    );
  }
}

async function findOfferOrThrow(courseId, offerId, db) {
  const offer = await courseOfferRepository.findOffer(courseId, offerId, db);
  if (!offer) throw new NotFoundError("Offer not found");
  return offer;
}

// ── Featured ────────────────────────────────────────────────────────────────

/** PATCH /api/courses/:courseId/featured  { isFeatured } */
async function setFeatured(courseIdParam, body = {}) {
  const courseId = parseId(courseIdParam, "course ID");
  if (typeof body.isFeatured !== "boolean") throw new BadRequestError("isFeatured must be true or false");

  const course = await findCourseOrThrow(courseId);
  if (course.isFeatured === body.isFeatured) {
    return { courseId, courseName: course.courseName, isFeatured: course.isFeatured, featuredAt: course.featuredAt };
  }
  return courseOfferRepository.setFeatured(courseId, {
    isFeatured: body.isFeatured,
    featuredAt: body.isFeatured ? new Date() : null,
  });
}

// ── Offers ──────────────────────────────────────────────────────────────────

/** GET /api/courses/:courseId/offers */
async function listOffers(courseIdParam) {
  const courseId = parseId(courseIdParam, "course ID");
  const course = await findCourseOrThrow(courseId);
  const offers = await courseOfferRepository.listOffers(courseId);
  const seats = await courseOfferRepository.countSeatsTaken(offers.map((o) => o.offerId));
  const now = new Date();
  return offers.map((offer) => formatOffer({ ...offer, seatsTaken: seats.get(offer.offerId) || 0 }, course, now));
}

/**
 * Create an offer inside an already-open transaction that holds the course lock.
 * Also used by course creation, so the course and its launch offer are saved together.
 */
async function createOfferInTransaction(tx, course, input, createdBy) {
  await assertNoOverlap(course.courseId, input.startsAt, input.endsAt, null, tx);
  return courseOfferRepository.createOffer({ courseId: course.courseId, createdBy, ...input }, tx);
}

/** POST /api/courses/:courseId/offers */
async function createOffer(courseIdParam, body, createdBy) {
  const courseId = parseId(courseIdParam, "course ID");

  return courseOfferRepository.withCourseLock(courseId, async (tx) => {
    const course = await findCourseOrThrow(courseId, tx);
    assertCanHaveOffers(course);
    const input = parseOfferInput(body, course.deliveryOptions);
    const offer = await createOfferInTransaction(tx, course, input, createdBy);
    return formatOffer(offer, course);
  });
}

/**
 * PATCH /api/courses/:courseId/offers/:offerId
 * Scheduled: everything can change. Running: label, endsAt and prices (not startsAt).
 */
async function updateOffer(courseIdParam, offerIdParam, body = {}) {
  const courseId = parseId(courseIdParam, "course ID");
  const offerId = parseId(offerIdParam, "offer ID");

  return courseOfferRepository.withCourseLock(courseId, async (tx) => {
    const course = await findCourseOrThrow(courseId, tx);
    const offer = await findOfferOrThrow(courseId, offerId, tx);
    const now = new Date();
    const status = offerStatus(offer, now);

    if (status === "ENDED") throw new ConflictError("This offer has ended and can no longer be changed");

    let changes;
    if (status === "SCHEDULED") {
      const input = parseOfferInput(
        {
          label: body.label !== undefined ? body.label : offer.label,
          startsAt: body.startsAt !== undefined ? body.startsAt : offer.startsAt.toISOString(),
          endsAt: body.endsAt !== undefined ? body.endsAt : offer.endsAt.toISOString(),
          prices:
            body.prices !== undefined
              ? body.prices
              : offer.prices.map((p) => ({ format: p.format, mode: p.mode, offerPrice: p.offerPrice.toString() })),
          offerType: body.offerType !== undefined ? body.offerType : offer.offerType,
          seatLimit: body.seatLimit !== undefined ? body.seatLimit : offer.seatLimit,
          fullPaymentOnly: body.fullPaymentOnly !== undefined ? body.fullPaymentOnly : offer.fullPaymentOnly,
        },
        course.deliveryOptions,
        now
      );
      changes = input;
    } else {
      // RUNNING: it has already started, so the start stays. Prices may change: students who
      // registered keep the offer price stored on their enrollment; new prices apply from now on.
      if (body.startsAt !== undefined && new Date(body.startsAt).getTime() !== offer.startsAt.getTime()) {
        throw new ConflictError("This offer is running, so its start cannot change");
      }
      changes = {};
      if (body.prices !== undefined) changes.prices = parseOfferPrices(body.prices, course.deliveryOptions);
      if (body.label !== undefined) changes.label = parseLabel(body.label);
      if (body.offerType !== undefined || body.seatLimit !== undefined || body.fullPaymentOnly !== undefined) {
        Object.assign(changes, parseOfferKind(body, offer));
      }
      if (body.endsAt !== undefined) {
        const endsAt = parseDateTime(body.endsAt, "Offer end");
        if (endsAt <= now) throw new BadRequestError("The new end must be in the future. To stop it now, end the offer");
        if (endsAt - offer.startsAt > MAX_OFFER_DAYS * DAY_MS) {
          throw new BadRequestError(`An offer can run for at most ${MAX_OFFER_DAYS} days`);
        }
        changes.endsAt = endsAt;
      }
      if (Object.keys(changes).length === 0) throw new BadRequestError("Nothing to update");
    }

    await assertNoOverlap(courseId, changes.startsAt || offer.startsAt, changes.endsAt || offer.endsAt, offerId, tx);
    const updated = await courseOfferRepository.updateOffer(offerId, changes, tx);
    return formatOffer(updated, course, now);
  });
}

/**
 * POST /api/courses/:courseId/offers/:offerId/end
 * Stops a running (or cancels a scheduled) offer now. Students who started paying keep
 * the offer price; unpaid ones move to the main price.
 */
async function endOffer(courseIdParam, offerIdParam) {
  const courseId = parseId(courseIdParam, "course ID");
  const offerId = parseId(offerIdParam, "offer ID");

  return courseOfferRepository.withCourseLock(courseId, async (tx) => {
    const course = await findCourseOrThrow(courseId, tx);
    const offer = await findOfferOrThrow(courseId, offerId, tx);
    if (offerStatus(offer) === "ENDED") throw new ConflictError("This offer has already ended");

    const updated = await courseOfferRepository.updateOffer(offerId, { cancelledAt: new Date() }, tx);
    return formatOffer(updated, course);
  });
}

/**
 * POST /api/courses/:courseId/offers/:offerId/reuse { startsAt?, endsAt, label? }
 * Runs a past (or current) offer again: same category, seat limit, payment rule and prices
 * (only prices still below the course's main price are kept), with new dates.
 */
async function reuseOffer(courseIdParam, offerIdParam, body = {}, createdBy) {
  const courseId = parseId(courseIdParam, "course ID");
  const offerId = parseId(offerIdParam, "offer ID");

  return courseOfferRepository.withCourseLock(courseId, async (tx) => {
    const course = await findCourseOrThrow(courseId, tx);
    assertCanHaveOffers(course);
    const source = await findOfferOrThrow(courseId, offerId, tx);
    const mainPrice = (format, mode) =>
      Number((course.deliveryOptions || []).find((o) => o.format === format && o.mode === mode && o.isActive !== false)?.price);
    const prices = source.prices
      .filter((p) => Number(p.offerPrice) < mainPrice(p.format, p.mode))
      .map((p) => ({ format: p.format, mode: p.mode, offerPrice: p.offerPrice.toString() }));
    if (prices.length === 0) {
      throw new ConflictError("None of this offer's prices are below the course's current prices. Create a new offer instead");
    }
    const input = parseOfferInput(
      {
        label: body.label !== undefined ? body.label : source.label,
        startsAt: body.startsAt,
        endsAt: body.endsAt,
        prices,
        offerType: body.offerType !== undefined ? body.offerType : source.offerType,
        seatLimit: body.seatLimit !== undefined ? body.seatLimit : source.seatLimit,
        fullPaymentOnly: body.fullPaymentOnly !== undefined ? body.fullPaymentOnly : source.fullPaymentOnly,
      },
      course.deliveryOptions
    );
    const offer = await createOfferInTransaction(tx, course, input, createdBy);
    return formatOffer({ ...offer, seatsTaken: 0 }, course);
  });
}

/** DELETE /api/courses/:courseId/offers/:offerId  (scheduled offers only) */
async function deleteOffer(courseIdParam, offerIdParam) {
  const courseId = parseId(courseIdParam, "course ID");
  const offerId = parseId(offerIdParam, "offer ID");

  return courseOfferRepository.withCourseLock(courseId, async (tx) => {
    const offer = await findOfferOrThrow(courseId, offerId, tx);
    if (offerStatus(offer) !== "SCHEDULED" || (offer._count?.enrollments ?? 0) > 0) {
      throw new ConflictError("Only an offer that has not started can be deleted. End it instead to keep its history");
    }
    await courseOfferRepository.deleteOffer(offerId, tx);
    return { offerId, deleted: true };
  });
}

module.exports = {
  setFeatured,
  listOffers,
  createOffer,
  updateOffer,
  endOffer,
  deleteOffer,
  reuseOffer,
  // Used by course creation and the pricing code
  parseOfferInput,
  createOfferInTransaction,
  offerStatus,
  formatOffer,
};
