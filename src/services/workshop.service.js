const crypto = require("crypto");
const workshopRepository = require("../repositories/workshop.repository");
const storageService = require("./storage.service");
const mpgsService = require("./mpgs.service");
const emailService = require("./email.service");
const eventPassService = require("./eventPass.service");
const groupInviteService = require("./groupInvite.service");
const { parseWhatsappGroupUrl } = require("../utils/whatsappGroupUrl");
const { detectSlipFileType } = require("../utils/fileSignature");
const { MPGS, FRONTEND_URL, WEBSITE_URL } = require("../config/env");
const { parseReturnUrl } = require("../utils/paymentReturn");
const { BadRequestError, NotFoundError, ConflictError } = require("../utils/errors");

/**
 * Workshops that candidates book a seat for.
 *
 * Booking flow (website and LMS alike):
 *   1. createBooking   - the registration form; a PENDING booking, no seat yet.
 *                        The candidate is emailed a "pay now" link, so they can
 *                        come back and pay later.
 *   2. startCheckout   - an MPGS hosted checkout session for that booking
 *   3. verifyBooking   - after the gateway sends the candidate back, the order is
 *                        checked with the gateway; when paid the booking receives
 *                        the next seat number and the confirmation email is sent
 *
 * A free workshop (price 0) skips 2 and 3: the seat is given when the form is sent.
 */

const STATUSES = ["DRAFT", "PUBLISHED", "CLOSED"];
const BOOKING_STATUSES = ["PENDING", "PAID", "FAILED"];
const POSTER_FOLDER = "workshop-posters";
const ALLOWED_POSTER_MIMES = ["image/jpeg", "image/png", "image/webp"];
const MAX_POSTER_SIZE_MB = 5;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ── Parsing helpers ─────────────────────────────────────────────────────────

function parseId(value, label) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestError(`Invalid ${label}`);
  return id;
}

function cleanText(value, { label, required = false, max = 200 }) {
  if (value === undefined || value === null || String(value).trim() === "") {
    if (required) throw new BadRequestError(`${label} is required`);
    return null;
  }
  const text = String(value).trim();
  if (text.length > max) throw new BadRequestError(`${label} must be at most ${max} characters`);
  return text;
}

/** Optional link to join an online workshop; only ever shown to people who have paid */
function parseJoinUrl(value) {
  const text = cleanText(value, { label: "Join link", max: 500 });
  if (text === null) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new BadRequestError("Join link must be a valid web address");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new BadRequestError("Join link must start with http:// or https://");
  }
  return url.toString();
}

/**
 * Validate the admin's workshop form. With `partial` only the fields present are
 * checked and returned (PATCH).
 */
function parseWorkshopInput(body = {}, { partial = false } = {}) {
  const data = {};
  const has = (key) => body[key] !== undefined;

  if (!partial || has("title")) data.title = cleanText(body.title, { label: "Title", required: true });
  if (!partial || has("description")) {
    data.description = cleanText(body.description, { label: "Description", max: 2000 });
  }
  if (!partial || has("venue")) data.venue = cleanText(body.venue, { label: "Venue", required: true, max: 300 });

  if (!partial || has("joinUrl")) data.joinUrl = parseJoinUrl(body.joinUrl);
  if (!partial || has("whatsappGroupUrl")) data.whatsappGroupUrl = parseWhatsappGroupUrl(body.whatsappGroupUrl);

  if (!partial || has("startsAt")) {
    const date = new Date(body.startsAt);
    if (!body.startsAt || Number.isNaN(date.getTime())) {
      throw new BadRequestError("Workshop date and time is required and must be a valid date");
    }
    data.startsAt = date;
  }

  if (!partial || has("price")) {
    const price = Number(body.price);
    if (body.price === "" || body.price === null || !Number.isFinite(price) || price < 0) {
      throw new BadRequestError("Price must be zero or a positive number");
    }
    data.price = Math.round(price * 100) / 100;
  }

  if (!partial || has("totalSlots")) {
    const slots = Number(body.totalSlots);
    if (!Number.isInteger(slots) || slots < 1 || slots > 10000) {
      throw new BadRequestError("Total slots must be a whole number between 1 and 10000");
    }
    data.totalSlots = slots;
  }

  if (has("isFeatured")) {
    if (typeof body.isFeatured !== "boolean") throw new BadRequestError("isFeatured must be true or false");
    data.isFeatured = body.isFeatured;
  }

  if (has("endsAt")) data.endsAt = eventPassService.parseEndsAt(body.endsAt);

  if (has("keepPublicAfterDate")) {
    if (typeof body.keepPublicAfterDate !== "boolean") {
      throw new BadRequestError("keepPublicAfterDate must be true or false");
    }
    data.keepPublicAfterDate = body.keepPublicAfterDate;
  }

  if (has("status")) {
    const status = String(body.status).toUpperCase();
    if (!STATUSES.includes(status)) throw new BadRequestError(`Status must be one of ${STATUSES.join(", ")}`);
    data.status = status;
  }

  return data;
}

function parseBookingForm(body = {}) {
  const firstName = cleanText(body.firstName, { label: "First name", required: true, max: 100 });
  const lastName = cleanText(body.lastName, { label: "Last name", max: 100 });
  const email = cleanText(body.email, { label: "Email", required: true, max: 200 }).toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new BadRequestError("Enter a valid email address");
  const phone = cleanText(body.phone, { label: "Phone", required: true, max: 30 });
  if (!/^[+\d][\d\s()-]{5,}$/.test(phone)) throw new BadRequestError("Enter a valid phone number");
  return { firstName, lastName, email, phone };
}

// ── Formatting ──────────────────────────────────────────────────────────────

function posterPath(workshop) {
  if (!workshop.posterImageKey) return null;
  // Versioned by the key so a replaced poster is never served from cache
  const version = crypto.createHash("sha1").update(workshop.posterImageKey).digest("hex").slice(0, 10);
  return `/api/public/workshops/${workshop.workshopId}/poster?v=${version}`;
}

/** Past its date and not kept public by an admin */
function hasEnded(workshop) {
  return !workshop.keepPublicAfterDate && new Date(workshop.startsAt) <= new Date();
}

function isBookable(workshop, bookedSlots) {
  return workshop.status === "PUBLISHED" && !hasEnded(workshop) && bookedSlots < workshop.totalSlots;
}

/** What anyone may see about a workshop */
function formatPublicWorkshop(workshop, bookedSlots) {
  return {
    workshopId: workshop.workshopId,
    title: workshop.title,
    description: workshop.description,
    startsAt: workshop.startsAt,
    venue: workshop.venue,
    price: Number(workshop.price),
    currencyCode: workshop.currencyCode,
    totalSlots: workshop.totalSlots,
    bookedSlots,
    availableSlots: Math.max(workshop.totalSlots - bookedSlots, 0),
    isBookable: isBookable(workshop, bookedSlots),
    isFeatured: workshop.isFeatured,
    /** Online sessions are joined through a personal link, never a public one */
    isOnline: eventPassService.isOnline(workshop),
    endsAt: workshop.endsAt ?? null,
    posterUrl: posterPath(workshop),
  };
}

function formatAdminWorkshop(workshop, bookedSlots) {
  return {
    ...formatPublicWorkshop(workshop, bookedSlots),
    status: workshop.status,
    keepPublicAfterDate: workshop.keepPublicAfterDate,
    joinUrl: workshop.joinUrl,
    whatsappGroupUrl: workshop.whatsappGroupUrl ?? null,
    posterImageKey: workshop.posterImageKey,
    createdBy: workshop.createdBy,
    createdAt: workshop.createdAt,
    updatedAt: workshop.updatedAt,
  };
}

/** What the candidate sees about their own booking */
function formatBooking(booking, bookedSlots) {
  return {
    reference: booking.reference,
    status: booking.status,
    source: booking.source,
    firstName: booking.firstName,
    lastName: booking.lastName,
    email: booking.email,
    phone: booking.phone,
    amount: Number(booking.amount),
    currencyCode: booking.currencyCode,
    slotNumber: booking.slotNumber,
    paidAt: booking.paidAt,
    createdAt: booking.createdAt,
    // The raw join link is only for an LMS student (signed in). A guest from the website joins through the
    // personal session link in their email, which is limited to this session and switches itself off afterwards.
    joinUrl: booking.status === "PAID" && booking.source === "LMS" ? booking.workshop?.joinUrl ?? null : null,
    hasPass: Boolean(booking.passTokenHash),
    workshop: booking.workshop ? formatPublicWorkshop(booking.workshop, bookedSlots) : undefined,
  };
}

function formatAdminBooking(booking, event) {
  return {
    bookingId: booking.bookingId,
    reference: booking.reference,
    status: booking.status,
    source: booking.source,
    studentId: booking.studentId,
    studentCode: booking.student?.studentCode ?? null,
    firstName: booking.firstName,
    lastName: booking.lastName,
    email: booking.email,
    phone: booking.phone,
    amount: Number(booking.amount),
    currencyCode: booking.currencyCode,
    orderId: booking.orderId,
    slotNumber: booking.slotNumber,
    paidAt: booking.paidAt,
    emailSentAt: booking.emailSentAt,
    createdAt: booking.createdAt,
    /** State of the guest's personal session link (never the link itself) */
    pass: eventPassService.adminPassView("workshop", booking, event),
  };
}

async function bookedSlotsFor(workshopId) {
  const counts = await workshopRepository.countPaidBookings([workshopId]);
  return counts.get(workshopId) || 0;
}

async function findWorkshopOrThrow(workshopId) {
  const workshop = await workshopRepository.findWorkshopById(workshopId);
  if (!workshop) throw new NotFoundError("Workshop not found");
  return workshop;
}

// ── Admin ───────────────────────────────────────────────────────────────────

async function listWorkshops(query = {}) {
  const status = query.status ? String(query.status).toUpperCase() : undefined;
  if (status && !STATUSES.includes(status)) throw new BadRequestError(`Status must be one of ${STATUSES.join(", ")}`);

  const workshops = await workshopRepository.listWorkshops({ status });
  const counts = await workshopRepository.countPaidBookings(workshops.map((e) => e.workshopId));
  return workshops.map((workshop) => formatAdminWorkshop(workshop, counts.get(workshop.workshopId) || 0));
}

async function getWorkshop(workshopIdParam) {
  const workshopId = parseId(workshopIdParam, "workshop ID");
  const workshop = await findWorkshopOrThrow(workshopId);
  const byStatus = await workshopRepository.countBookingsByStatus(workshopId);
  return {
    ...formatAdminWorkshop(workshop, byStatus.PAID || 0),
    bookingCounts: { PAID: byStatus.PAID || 0, PENDING: byStatus.PENDING || 0, FAILED: byStatus.FAILED || 0 },
  };
}

async function createWorkshop(body, createdBy) {
  const data = parseWorkshopInput(body);
  eventPassService.assertEndsAfterStart(data.startsAt, data.endsAt);
  const workshop = await workshopRepository.createWorkshop({
    ...data,
    currencyCode: MPGS.CURRENCY,
    status: data.status || "DRAFT",
    createdBy,
  });
  return formatAdminWorkshop(workshop, 0);
}

async function updateWorkshop(workshopIdParam, body) {
  const workshopId = parseId(workshopIdParam, "workshop ID");
  const existing = await findWorkshopOrThrow(workshopId);
  const data = parseWorkshopInput(body, { partial: true });
  if (Object.keys(data).length === 0) throw new BadRequestError("No changes were sent");
  eventPassService.assertEndsAfterStart(
    data.startsAt ?? existing.startsAt,
    data.endsAt !== undefined ? data.endsAt : existing.endsAt
  );

  const bookedSlots = await bookedSlotsFor(workshopId);
  if (data.totalSlots !== undefined && data.totalSlots < bookedSlots) {
    throw new ConflictError(`${bookedSlots} slots are already booked; total slots cannot be lower than that`);
  }

  const workshop = await workshopRepository.updateWorkshop(workshopId, data);
  return formatAdminWorkshop(workshop, bookedSlots);
}

async function deleteWorkshop(workshopIdParam) {
  const workshopId = parseId(workshopIdParam, "workshop ID");
  const workshop = await findWorkshopOrThrow(workshopId);
  const bookedSlots = await bookedSlotsFor(workshopId);
  if (bookedSlots > 0) {
    throw new ConflictError(
      `This workshop has ${bookedSlots} paid booking(s) and cannot be deleted. Close it instead to stop new bookings.`
    );
  }
  await workshopRepository.deleteWorkshop(workshopId);
  if (workshop.posterImageKey) storageService.deleteFile(workshop.posterImageKey);
  return { workshopId };
}

async function listBookings(workshopIdParam, query = {}) {
  const workshopId = parseId(workshopIdParam, "workshop ID");
  const event = await findWorkshopOrThrow(workshopId);
  const status = query.status ? String(query.status).toUpperCase() : undefined;
  if (status && !BOOKING_STATUSES.includes(status)) {
    throw new BadRequestError(`Status must be one of ${BOOKING_STATUSES.join(", ")}`);
  }
  const search = query.search ? String(query.search).trim().slice(0, 100) : undefined;
  const bookings = await workshopRepository.listBookings(workshopId, { status, search });
  return bookings.map((b) => formatAdminBooking(b, event));
}

async function uploadPoster(workshopIdParam, file) {
  const workshopId = parseId(workshopIdParam, "workshop ID");
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new BadRequestError("A poster image file is required (form field 'poster')");
  }
  const detected = detectSlipFileType(file.buffer);
  if (!detected || !ALLOWED_POSTER_MIMES.includes(detected.mime)) {
    throw new BadRequestError("Poster must be a JPEG, PNG or WebP image");
  }

  const workshop = await findWorkshopOrThrow(workshopId);
  const { key } = await storageService.uploadFile({
    buffer: file.buffer,
    originalname: `poster.${detected.ext}`,
    mimetype: detected.mime,
    folder: POSTER_FOLDER,
  });

  let updated;
  try {
    updated = await workshopRepository.updateWorkshop(workshopId, { posterImageKey: key });
  } catch (err) {
    await storageService.deleteFile(key);
    throw err;
  }
  if (workshop.posterImageKey && workshop.posterImageKey !== key) storageService.deleteFile(workshop.posterImageKey);

  return formatAdminWorkshop(updated, await bookedSlotsFor(workshopId));
}

async function removePoster(workshopIdParam) {
  const workshopId = parseId(workshopIdParam, "workshop ID");
  const workshop = await findWorkshopOrThrow(workshopId);
  const updated = await workshopRepository.updateWorkshop(workshopId, { posterImageKey: null });
  if (workshop.posterImageKey) storageService.deleteFile(workshop.posterImageKey);
  return formatAdminWorkshop(updated, await bookedSlotsFor(workshopId));
}

async function resendConfirmation(workshopIdParam, bookingIdParam) {
  const workshopId = parseId(workshopIdParam, "workshop ID");
  const bookingId = parseId(bookingIdParam, "booking ID");
  const booking = await workshopRepository.findBookingById(bookingId);
  if (!booking || booking.workshopId !== workshopId) throw new NotFoundError("Booking not found");
  if (booking.status !== "PAID") throw new ConflictError("Only paid bookings have a confirmation to send");

  const result = await sendConfirmationEmail(booking);
  if (!result.sent) throw new ConflictError(`The email could not be sent: ${result.error || "unknown error"}`);
  const fresh = await workshopRepository.findBookingById(bookingId);
  return formatAdminBooking(fresh, fresh.workshop);
}

/** Email the WhatsApp group link to everyone holding a confirmed seat */
async function sendGroupLink(workshopIdParam) {
  const workshopId = parseId(workshopIdParam, "workshop ID");
  const workshop = await findWorkshopOrThrow(workshopId);
  if (!workshop.whatsappGroupUrl) throw new ConflictError("This workshop has no WhatsApp group link yet");
  const bookings = await workshopRepository.listBookings(workshopId, { status: "PAID" });
  return groupInviteService.sendInvites(
    bookings.map((b) => ({ email: b.email, fullName: [b.firstName, b.lastName].filter(Boolean).join(" ") })),
    { groupLabel: workshop.title, whatsappUrl: workshop.whatsappGroupUrl }
  );
}

/** Email an unpaid booking its "pay now" link again */
async function sendPaymentLink(workshopIdParam, bookingIdParam) {
  const workshopId = parseId(workshopIdParam, "workshop ID");
  const bookingId = parseId(bookingIdParam, "booking ID");
  const booking = await workshopRepository.findBookingById(bookingId);
  if (!booking || booking.workshopId !== workshopId) throw new NotFoundError("Booking not found");
  if (booking.status === "PAID") throw new ConflictError("This booking is already paid");
  assertBookable(booking.workshop, await bookedSlotsFor(workshopId));

  const result = await sendPaymentRequestEmail(booking);
  if (!result.sent) throw new ConflictError(`The email could not be sent: ${result.error || "unknown error"}`);
  return formatAdminBooking(booking, booking.workshop);
}

// ── Public / student ────────────────────────────────────────────────────────

/** Published workshops that have not happened yet, soonest first */
async function listPublicWorkshops() {
  const workshops = await workshopRepository.listWorkshops({ status: "PUBLISHED", upcomingOnly: true });
  const counts = await workshopRepository.countPaidBookings(workshops.map((e) => e.workshopId));
  return workshops.map((workshop) => formatPublicWorkshop(workshop, counts.get(workshop.workshopId) || 0));
}

async function getPublicWorkshop(workshopIdParam) {
  const workshopId = parseId(workshopIdParam, "workshop ID");
  const workshop = await workshopRepository.findWorkshopById(workshopId);
  if (!workshop || workshop.status !== "PUBLISHED") throw new NotFoundError("Workshop not found");
  return formatPublicWorkshop(workshop, await bookedSlotsFor(workshopId));
}

async function getPosterUrl(workshopIdParam) {
  const workshopId = parseId(workshopIdParam, "workshop ID");
  const workshop = await workshopRepository.findWorkshopById(workshopId);
  if (!workshop || !workshop.posterImageKey) throw new NotFoundError("Poster not found");
  return storageService.getSignedDownloadUrl({ key: workshop.posterImageKey, inline: true });
}

/**
 * The LMS student's view: upcoming workshops, the seats they already hold, and
 * registrations still waiting for payment (one per workshop, the latest).
 */
async function listStudentWorkshops(studentId) {
  const [workshops, paid, open] = await Promise.all([
    listPublicWorkshops(),
    workshopRepository.listStudentPaidBookings(studentId),
    workshopRepository.listStudentOpenBookings(studentId),
  ]);

  const paidWorkshopIds = new Set(paid.map((b) => b.workshopId));
  const pending = [];
  const seen = new Set();
  for (const booking of open) {
    if (paidWorkshopIds.has(booking.workshopId) || seen.has(booking.workshopId)) continue;
    seen.add(booking.workshopId);
    pending.push(booking);
  }

  const counts = await workshopRepository.countPaidBookings([
    ...new Set([...paid, ...pending].map((b) => b.workshopId)),
  ]);
  return {
    workshops,
    myBookings: paid.map((b) => formatBooking(b, counts.get(b.workshopId) || 0)),
    pendingBookings: pending.map((b) => formatBooking(b, counts.get(b.workshopId) || 0)),
  };
}

function assertBookable(workshop, bookedSlots) {
  if (workshop.status !== "PUBLISHED") throw new ConflictError("Bookings for this workshop are closed");
  if (hasEnded(workshop)) throw new ConflictError("This workshop has already taken place");
  if (bookedSlots >= workshop.totalSlots) throw new ConflictError("Sorry, this workshop is fully booked");
}

/**
 * The registration form. A booking does not hold a seat until it is paid.
 * @param {string|number} workshopIdParam
 * @param {object} body - firstName, lastName, email, phone
 * @param {{studentId?: number|null}} [options] - set for LMS bookings
 */
async function createBooking(workshopIdParam, body, { studentId = null } = {}) {
  const workshopId = parseId(workshopIdParam, "workshop ID");
  const form = parseBookingForm(body);
  const workshop = await workshopRepository.findWorkshopById(workshopId);
  if (!workshop || workshop.status === "DRAFT") throw new NotFoundError("Workshop not found");

  assertBookable(workshop, await bookedSlotsFor(workshopId));

  if (await workshopRepository.findPaidBookingByEmail(workshopId, form.email)) {
    throw new ConflictError("This email address already has a confirmed slot for this workshop");
  }

  // Registering again before paying reuses the earlier registration, so the
  // admin sees one row per candidate and the old "pay now" link keeps working.
  const existing = await workshopRepository.findOpenBooking(workshopId, form.email, studentId);
  const fields = { ...form, amount: workshop.price, currencyCode: workshop.currencyCode };
  let booking = existing
    ? await workshopRepository.updateBooking(existing.bookingId, { ...fields, status: "PENDING" })
    : await workshopRepository.createBooking({
        ...fields,
        workshopId,
        studentId,
        source: studentId ? "LMS" : "WEBSITE",
      });

  if (Number(booking.amount) === 0) {
    booking = await completePaidBooking(booking.bookingId);
  } else {
    // The registration stands even if the email cannot be sent; the candidate
    // goes straight on to the payment step either way.
    await sendPaymentRequestEmail(booking);
  }

  return formatBooking(booking, await bookedSlotsFor(workshopId));
}

/** Where a candidate pays for their booking: the site they registered on */
function paymentLink(booking) {
  return booking.source === "LMS"
    ? `${FRONTEND_URL.replace(/\/$/, "")}/student/workshops?pay=${booking.reference}`
    : `${WEBSITE_URL}/workshops/booking?ref=${booking.reference}`;
}

async function findBookingForCaller(reference, { studentId = null } = {}) {
  if (typeof reference !== "string" || !/^[0-9a-f-]{36}$/i.test(reference)) {
    throw new NotFoundError("Booking not found");
  }
  const booking = await workshopRepository.findBookingByReference(reference);
  // An LMS student may only see bookings made from their own account
  if (!booking || (studentId && booking.studentId !== studentId)) throw new NotFoundError("Booking not found");
  return booking;
}

async function getBooking(reference, options) {
  const booking = await findBookingForCaller(reference, options);
  return formatBooking(booking, await bookedSlotsFor(booking.workshopId));
}

/**
 * Start (or restart) payment for a booking.
 * @returns {Promise<{sessionId: string, checkoutScriptUrl: string, booking: object}>}
 */
async function startCheckout(reference, body = {}, options) {
  let booking = await findBookingForCaller(reference, options);
  const returnUrl = parseReturnUrl(body.returnUrl, { ref: booking.reference });

  // A previous attempt may have been paid even though the candidate never came
  // back to the site; settle it before charging them again.
  if (booking.status !== "PAID" && booking.orderId) {
    booking = await settleWithGateway(booking);
  }
  if (booking.status === "PAID") throw new ConflictError("This booking is already paid");

  assertBookable(booking.workshop, await bookedSlotsFor(booking.workshopId));
  if (await workshopRepository.findPaidBookingByEmail(booking.workshopId, booking.email)) {
    throw new ConflictError("This email address already has a confirmed slot for this workshop");
  }

  const orderId = `WS${booking.bookingId}T${Date.now().toString().slice(-10)}`;
  const { sessionId } = await mpgsService.createCheckoutSession({
    orderId,
    amount: Number(booking.amount),
    currency: booking.currencyCode,
    description: `Workshop: ${booking.workshop.title}`,
    reference: `WORKSHOP-${booking.bookingId}`,
    returnUrl: returnUrl.toString(),
    merchantSiteUrl: returnUrl.origin,
    customer: { email: booking.email, firstName: booking.firstName, lastName: booking.lastName, phone: booking.phone },
  });

  booking = await workshopRepository.updateBooking(booking.bookingId, { orderId, status: "PENDING" });
  return {
    sessionId,
    checkoutScriptUrl: mpgsService.checkoutScriptUrl(),
    booking: formatBooking(booking, await bookedSlotsFor(booking.workshopId)),
  };
}

/**
 * Called when the candidate comes back from the payment page. Asks the gateway
 * for the order's status and, when paid, confirms the seat.
 */
async function verifyBooking(reference, options) {
  let booking = await findBookingForCaller(reference, options);
  if (booking.status !== "PAID" && booking.orderId) {
    booking = await settleWithGateway(booking);
  }
  return formatBooking(booking, await bookedSlotsFor(booking.workshopId));
}

/** Bring a booking in line with its gateway order. Returns the updated booking. */
async function settleWithGateway(booking) {
  const order = await mpgsService.getOrder(booking.orderId);

  if (order.isPaid) {
    const amountMatches =
      order.amount === null ||
      (Math.abs(order.amount - Number(booking.amount)) < 0.005 &&
        (!order.currency || order.currency === booking.currencyCode));
    if (!amountMatches) {
      console.error(
        `[workshop] booking ${booking.bookingId}: gateway amount ${order.amount} ${order.currency} does not match ${booking.amount} ${booking.currencyCode}`
      );
      return booking;
    }
    return completePaidBooking(booking.bookingId);
  }

  if (order.isFailed && booking.status !== "FAILED") {
    return workshopRepository.updateBooking(booking.bookingId, { status: "FAILED" });
  }
  return booking;
}

/** Give the booking its seat and send the confirmation (once) */
async function completePaidBooking(bookingId) {
  const { booking, newlyPaid } = await workshopRepository.confirmBookingPaid(bookingId);
  if (newlyPaid) {
    if (booking.slotNumber > booking.workshop.totalSlots) {
      // Two candidates paid for the last seat at the same moment
      console.warn(
        `[workshop] workshop ${booking.workshopId} is over capacity: booking ${booking.bookingId} received slot ${booking.slotNumber} of ${booking.workshop.totalSlots}`
      );
    }
    await sendConfirmationEmail(booking);
    return workshopRepository.findBookingById(bookingId);
  }
  return booking;
}

async function sendPaymentRequestEmail(booking) {
  return emailService.sendWorkshopPaymentRequest({
    to: booking.email,
    fullName: [booking.firstName, booking.lastName].filter(Boolean).join(" "),
    workshopTitle: booking.workshop.title,
    startsAt: booking.workshop.startsAt,
    venue: booking.workshop.venue,
    amount: Number(booking.amount),
    currencyCode: booking.currencyCode,
    reference: booking.reference,
    payUrl: paymentLink(booking),
  });
}

async function sendConfirmationEmail(booking) {
  const event = booking.workshop;

  // A guest from the website has no LMS login: an online session is joined through a personal link
  // in this email. Issuing it here means a re-sent confirmation always carries a working link
  // (the old one stops working, so a link that leaked can be replaced).
  let passUrl = null;
  if (eventPassService.isPassEligible(booking, event)) {
    ({ url: passUrl } = await eventPassService.issuePass("workshop", booking.bookingId));
  }

  const result = await emailService.sendWorkshopBookingConfirmation({
    to: booking.email,
    fullName: [booking.firstName, booking.lastName].filter(Boolean).join(" "),
    workshopTitle: event.title,
    slotNumber: booking.slotNumber,
    startsAt: event.startsAt,
    venue: event.venue,
    amount: Number(booking.amount),
    currencyCode: booking.currencyCode,
    reference: booking.reference,
    // An LMS student joins through the portal; a website guest through their personal session link
    joinUrl: booking.source === "LMS" ? event.joinUrl : null,
    passUrl,
    whatsappUrl: event.whatsappGroupUrl || undefined,
  });
  if (result.sent) {
    await workshopRepository.updateBooking(booking.bookingId, { emailSentAt: new Date() });
  }
  return result;
}

/** Switch a guest's personal session link off or on (admin). The link is kept either way. */
async function setPassRevoked(workshopIdParam, bookingIdParam, revoked) {
  const workshopId = parseId(workshopIdParam, "workshop ID");
  const bookingId = parseId(bookingIdParam, "booking ID");
  const booking = await workshopRepository.findBookingById(bookingId);
  if (!booking || booking.workshopId !== workshopId) throw new NotFoundError("Booking not found");
  if (!booking.passTokenHash) {
    throw new ConflictError("This booking has no session link yet. Send the confirmation to issue one.");
  }
  await eventPassService.setRevoked("workshop", bookingId, revoked);
  const fresh = await workshopRepository.findBookingById(bookingId);
  return formatAdminBooking(fresh, fresh.workshop);
}

const deactivatePass = (a, b) => setPassRevoked(a, b, true);
const reactivatePass = (a, b) => setPassRevoked(a, b, false);

/**
 * A guest who lost their email asks for their session link again. The new link goes only to
 * the email on the booking, so knowing the booking reference reveals nothing.
 */
async function resendPassByReference(reference) {
  if (typeof reference !== "string" || !/^[0-9a-f-]{36}$/i.test(reference)) throw new NotFoundError("Booking not found");
  const booking = await workshopRepository.findBookingByReference(reference);
  if (!booking) throw new NotFoundError("Booking not found");
  const event = booking.workshop;
  if (!eventPassService.isPassEligible(booking, event)) {
    throw new ConflictError("This booking does not have an online session link");
  }
  if (booking.passRevokedAt) throw new ConflictError("This session link has been switched off. Please contact us.");
  if (new Date() > eventPassService.eventWindow("workshop", event).expiresAt) {
    throw new ConflictError("This session has ended, so its link is no longer active");
  }
  if (eventPassService.resendTooSoon(booking)) {
    throw new eventPassService.AppError(
      "We just sent your link. Please wait a couple of minutes, then check your inbox and spam folder.",
      429
    );
  }
  const result = await sendConfirmationEmail(booking);
  if (!result.sent) throw new eventPassService.AppError("We could not send the email. Please try again shortly.", 503);
  return { sent: true };
}

module.exports = {
  MAX_POSTER_SIZE_MB,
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
  resendPassByReference,
  listPublicWorkshops,
  getPublicWorkshop,
  getPosterUrl,
  listStudentWorkshops,
  createBooking,
  getBooking,
  startCheckout,
  verifyBooking,
};
