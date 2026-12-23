const courseRepository = require("../repositories/course.repository");
const batchSchedule = require("./batchSchedule.service");
const { findRunningOffer, offerPriceFor, offerEffectiveEnd } = require("../utils/coursePricing");
const { FRONTEND_URL } = require("../config/env");

// The public course catalogue: every ACTIVE course, paid and free, in a shape
// partner websites (e.g. the institute's marketing site) can render directly.
// Everything returned here is visible to anonymous callers.

const METADATA_PATTERN = /<!--\s*METADATA:\s*(\{[\s\S]*?\})\s*-->/i;
const METADATA_STRIP_PATTERN = /<!--\s*METADATA:[\s\S]*?-->/gi;

const MAX_SHORT_TEXT_LENGTH = 150;
const MAX_LIST_ITEM_LENGTH = 300;
const MAX_LIST_ITEMS = 20;

function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function parseCourseId(courseIdParam) {
  const courseId = Number(courseIdParam);
  if (!Number.isInteger(courseId) || courseId <= 0) {
    throw httpError("Invalid course ID. Must be a positive integer");
  }
  return courseId;
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

function cleanList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => cleanText(item, MAX_LIST_ITEM_LENGTH))
    .filter(Boolean)
    .slice(0, MAX_LIST_ITEMS);
}

/**
 * Split a course description into its readable synopsis and the overview
 * fields the admin stores in a hidden <!-- METADATA: {...} --> tag. Only known
 * fields of the expected types are kept, so nothing else in the tag is exposed.
 *
 * @param {string|null|undefined} description
 * @returns {{synopsis: string, level: string|null, instructor: string|null, deliveryModes: string[], whoCanApply: string[]}}
 */
/** Online, Physical or Hybrid (older courses saved free text such as "Online access") */
function classModeOf(lines) {
  const text = lines.join(" ").toLowerCase();
  const physical = /(physical|in-person|in person|classroom|on-site|onsite)/.test(text);
  if (text.includes("hybrid") || (physical && /(online|virtual|zoom)/.test(text))) return "Hybrid";
  return physical ? "Physical" : "Online";
}

function parseCourseOverview(description) {
  const overview = { synopsis: "", level: null, instructor: null, deliveryModes: [], whoCanApply: [] };
  if (!description) return overview;

  overview.synopsis = description.replace(METADATA_STRIP_PATTERN, "").trim();

  const match = description.match(METADATA_PATTERN);
  if (!match) return overview;

  let meta;
  try {
    meta = JSON.parse(match[1]);
  } catch {
    return overview;
  }
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return overview;

  overview.level = cleanText(meta.level, MAX_SHORT_TEXT_LENGTH);
  overview.instructor = cleanText(meta.instructor, MAX_SHORT_TEXT_LENGTH);
  const modes = cleanList(meta.deliveryModes);
  overview.deliveryModes = modes.length ? [classModeOf(modes)] : [];
  overview.whoCanApply = cleanList(meta.whoCanApply);
  return overview;
}

/**
 * Prices of one delivery option.
 *   price         - what a student registering now pays (the offer price while it runs)
 *   originalPrice - the course's main price
 *   offerPrice    - the offer price, or null when this option has no offer running
 * `price` has always meant "what to charge", so sites that only read it charge correctly.
 */
function toPublicOption(option, offer) {
  const originalPrice = Number(option.price);
  const offerPrice = offer ? offerPriceFor(offer, option.format, option.mode) : null;
  const applies = offerPrice !== null && offerPrice > 0 && offerPrice < originalPrice;
  return {
    format: option.format,
    mode: option.mode,
    price: applies ? offerPrice : originalPrice,
    originalPrice,
    offerPrice: applies ? offerPrice : null,
  };
}

function toPublicCatalogueCourse(course, now = new Date(), schedules = []) {
  const overview = parseCourseOverview(course.description);
  const offer = course.isFree ? null : findRunningOffer(course.offers, now);
  // Free courses carry no prices, so a stale option row can never price one
  const deliveryOptions = course.isFree ? [] : course.deliveryOptions.map((o) => toPublicOption(o, offer));
  const offerApplies = deliveryOptions.some((o) => o.offerPrice !== null);

  return {
    courseId: course.courseId,
    courseName: course.courseName,
    ...overview,
    durationWeeks: course.durationWeeks,
    isFree: course.isFree,
    isFeatured: Boolean(course.isFeatured),
    currencyCode: course.currencyCode,
    coverImageKey: course.coverImageKey,
    // Where a free course is joined: the LMS's public free-course page
    joinUrl: course.isFree ? `${FRONTEND_URL.replace(/\/$/, "")}/free-courses/${course.courseId}` : null,
    createdAt: course.createdAt,
    modules: course.modules.map((m) => ({ moduleName: m.moduleName, moduleOrder: m.moduleOrder })),
    // The running limited-time offer, shown only when it lowers at least one price
    offer: offerApplies
      ? {
          label: offer.label,
          startsAt: offer.startsAt,
          endsAt: offerEffectiveEnd(offer),
          offerType: offer.offerType || "EARLY_BIRD",
          /** Seats left on a seat-limited offer */
          seatsLeft:
            offer.offerType === "SEAT_LIMITED" && offer.seatLimit
              ? Math.max(0, offer.seatLimit - (offer._count?.enrollments ?? 0))
              : null,
          /** The offer price is for paying the whole fee at once; installment plans pay the main price */
          fullPaymentOnly: offer.fullPaymentOnly !== false,
        }
      : null,
    deliveryOptions,
    /** How the fee can be paid: FULL_PAYMENT, TWO_INSTALLMENTS, MONTHLY (full payment is always allowed) */
    paymentTypes: course.isFree
      ? []
      : ["FULL_PAYMENT", ...(course.paymentOptions || []).filter((o) => o.isEnabled && o.paymentType !== "FULL_PAYMENT").map((o) => o.paymentType)],
    courseCode: course.courseCode ?? null,
    /** AFTER_OL, AFTER_AL, PROFESSIONAL, UNDERGRADUATE or POSTGRADUATE; null when not set */
    category: course.category ?? null,
    /** Schedules a Group student can choose (e.g. Weekends, Weekday evenings); empty = no choice */
    schedules: course.isFree ? [] : schedules.map((s) => ({ label: s.label, details: s.details, startDate: s.startDate })),
  };
}

/**
 * Every active course, for the public catalogue
 * @returns {Promise<Array<object>>}
 */
async function listPublicCourses() {
  const courses = await courseRepository.getPublicCatalogueCourses();
  const now = new Date();
  const schedules = await batchSchedule.schedulesFor(courses.map((c) => c.courseId), { now });
  return courses.map((course) => toPublicCatalogueCourse(course, now, schedules.get(course.courseId)));
}

/**
 * One active course, for the public catalogue. Inactive and draft courses
 * answer 404 so the public route cannot be used to probe them.
 * @param {string|number} courseIdParam
 * @returns {Promise<object>}
 */
async function getPublicCourse(courseIdParam) {
  const courseId = parseCourseId(courseIdParam);
  const [course] = await courseRepository.getPublicCatalogueCourses({ courseId });
  if (!course) throw httpError("Course not found", 404);
  const schedules = await batchSchedule.schedulesFor([course.courseId]);
  return toPublicCatalogueCourse(course, new Date(), schedules.get(course.courseId));
}

module.exports = {
  parseCourseOverview,
  listPublicCourses,
  getPublicCourse,
};
