const crypto = require("crypto");
const mockExamRepository = require("../repositories/mockExam.repository");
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
 * Physical mock exams that candidates book a seat for.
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
 * A free exam (price 0) skips 2 and 3: the seat is given when the form is sent.
 */

const STATUSES = ["DRAFT", "PUBLISHED", "CLOSED"];
const BOOKING_STATUSES = ["PENDING", "PAID", "FAILED"];
const POSTER_FOLDER = "mock-exam-posters";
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

/**
 * Validate the admin's exam form. With `partial` only the fields present are
 * checked and returned (PATCH).
 */
function parseExamInput(body = {}, { partial = false } = {}) {
  const data = {};
  const has = (key) => body[key] !== undefined;

  if (!partial || has("title")) data.title = cleanText(body.title, { label: "Title", required: true });
  if (!partial || has("description")) {
    data.description = cleanText(body.description, { label: "Description", max: 2000 });
  }
  if (!partial || has("venue")) data.venue = cleanText(body.venue, { label: "Venue", required: true, max: 300 });

  if (!partial || has("examDate")) {
    const date = new Date(body.examDate);
    if (!body.examDate || Number.isNaN(date.getTime())) {
      throw new BadRequestError("Exam date and time is required and must be a valid date");
    }
    data.examDate = date;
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

  if (!partial || has("joinUrl")) data.joinUrl = eventPassService.parseJoinUrl(body.joinUrl);
  if (!partial || has("whatsappGroupUrl")) data.whatsappGroupUrl = parseWhatsappGroupUrl(body.whatsappGroupUrl);
  if (has("endsAt")) data.endsAt = eventPassService.parseEndsAt(body.endsAt);

  if (has("onlineExam")) {
    if (typeof body.onlineExam !== "boolean") throw new BadRequestError("onlineExam must be true or false");
    data.onlineExam = body.onlineExam;
  }
  if (has("examDurationMins")) {
    if (body.examDurationMins === null || body.examDurationMins === "") {
      data.examDurationMins = null;
    } else {
      const mins = Number(body.examDurationMins);
      if (!Number.isInteger(mins) || mins < 5 || mins > 600) {
        throw new BadRequestError("Time allowed must be a whole number of minutes between 5 and 600");
      }
      data.examDurationMins = mins;
    }
  }
  if (has("passMarkPercent")) {
    if (body.passMarkPercent === null || body.passMarkPercent === "") {
      data.passMarkPercent = null;
    } else {
      const pct = Number(body.passMarkPercent);
      if (!Number.isInteger(pct) || pct < 1 || pct > 100) throw new BadRequestError("Pass mark must be a whole number between 1 and 100");
      data.passMarkPercent = pct;
    }
  }
  if (has("showAnswersAfter")) {
    if (typeof body.showAnswersAfter !== "boolean") throw new BadRequestError("showAnswersAfter must be true or false");
    data.showAnswersAfter = body.showAnswersAfter;
  }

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

function posterPath(exam) {
  if (!exam.posterImageKey) return null;
  // Versioned by the key so a replaced poster is never served from cache
  const version = crypto.createHash("sha1").update(exam.posterImageKey).digest("hex").slice(0, 10);
  return `/api/public/mock-exams/${exam.mockExamId}/poster?v=${version}`;
}

/** Past its date and not kept public by an admin */
function hasEnded(exam) {
  return !exam.keepPublicAfterDate && new Date(exam.examDate) <= new Date();
}

function isBookable(exam, bookedSlots) {
  return exam.status === "PUBLISHED" && !hasEnded(exam) && bookedSlots < exam.totalSlots;
}

/** What anyone may see about an exam */
function formatPublicExam(exam, bookedSlots) {
  return {
    mockExamId: exam.mockExamId,
    title: exam.title,
    description: exam.description,
    examDate: exam.examDate,
    venue: exam.venue,
    price: Number(exam.price),
    currencyCode: exam.currencyCode,
    totalSlots: exam.totalSlots,
    bookedSlots,
    availableSlots: Math.max(exam.totalSlots - bookedSlots, 0),
    isBookable: isBookable(exam, bookedSlots),
    isFeatured: exam.isFeatured,
    /** Online sessions are joined through a personal link, never a public one */
    isOnline: eventPassService.isOnline(exam),
    /** Taken in the system: the candidate answers the exam's questions through their session link */
    onlineExam: exam.onlineExam,
    endsAt: exam.endsAt ?? null,
    posterUrl: posterPath(exam),
  };
}

function formatAdminExam(exam, bookedSlots) {
  return {
    ...formatPublicExam(exam, bookedSlots),
    status: exam.status,
    keepPublicAfterDate: exam.keepPublicAfterDate,
    joinUrl: exam.joinUrl,
    whatsappGroupUrl: exam.whatsappGroupUrl ?? null,
    examDurationMins: exam.examDurationMins ?? null,
    passMarkPercent: exam.passMarkPercent ?? null,
    showAnswersAfter: exam.showAnswersAfter,
    paperQuestionCount: exam._count?.paperQuestions ?? 0,
    posterImageKey: exam.posterImageKey,
    createdBy: exam.createdBy,
    createdAt: exam.createdAt,
    updatedAt: exam.updatedAt,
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
    joinUrl: booking.status === "PAID" && booking.source === "LMS" ? booking.mockExam?.joinUrl ?? null : null,
    hasPass: Boolean(booking.passTokenHash),
    exam: booking.mockExam ? formatPublicExam(booking.mockExam, bookedSlots) : undefined,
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
    pass: eventPassService.adminPassView("mock_exam", booking, event),
  };
}

async function bookedSlotsFor(mockExamId) {
  const counts = await mockExamRepository.countPaidBookings([mockExamId]);
  return counts.get(mockExamId) || 0;
}

async function findExamOrThrow(mockExamId) {
  const exam = await mockExamRepository.findExamById(mockExamId);
  if (!exam) throw new NotFoundError("Mock exam not found");
  return exam;
}

// ── Admin ───────────────────────────────────────────────────────────────────

async function listExams(query = {}) {
  const status = query.status ? String(query.status).toUpperCase() : undefined;
  if (status && !STATUSES.includes(status)) throw new BadRequestError(`Status must be one of ${STATUSES.join(", ")}`);

  const exams = await mockExamRepository.listExams({ status });
  const counts = await mockExamRepository.countPaidBookings(exams.map((e) => e.mockExamId));
  return exams.map((exam) => formatAdminExam(exam, counts.get(exam.mockExamId) || 0));
}

async function getExam(mockExamIdParam) {
  const mockExamId = parseId(mockExamIdParam, "mock exam ID");
  const exam = await findExamOrThrow(mockExamId);
  const byStatus = await mockExamRepository.countBookingsByStatus(mockExamId);
  return {
    ...formatAdminExam(exam, byStatus.PAID || 0),
    bookingCounts: { PAID: byStatus.PAID || 0, PENDING: byStatus.PENDING || 0, FAILED: byStatus.FAILED || 0 },
  };
}

async function createExam(body, createdBy) {
  const data = parseExamInput(body);
  eventPassService.assertEndsAfterStart(data.examDate, data.endsAt);
  if (data.onlineExam && data.status === "PUBLISHED") {
    throw new ConflictError("An online exam needs a question paper before it can be published. Save it as a draft, add the questions, then publish.");
  }
  const exam = await mockExamRepository.createExam({
    ...data,
    currencyCode: MPGS.CURRENCY,
    status: data.status || "DRAFT",
    createdBy,
  });
  return formatAdminExam(exam, 0);
}

async function updateExam(mockExamIdParam, body) {
  const mockExamId = parseId(mockExamIdParam, "mock exam ID");
  const existing = await findExamOrThrow(mockExamId);
  const data = parseExamInput(body, { partial: true });
  if (Object.keys(data).length === 0) throw new BadRequestError("No changes were sent");
  eventPassService.assertEndsAfterStart(
    data.examDate ?? existing.examDate,
    data.endsAt !== undefined ? data.endsAt : existing.endsAt
  );

  const bookedSlots = await bookedSlotsFor(mockExamId);
  if (data.totalSlots !== undefined && data.totalSlots < bookedSlots) {
    throw new ConflictError(`${bookedSlots} slots are already booked; total slots cannot be lower than that`);
  }

  // An online exam cannot go live with nothing to answer
  const willBeOnline = data.onlineExam ?? existing.onlineExam;
  const willBePublished = (data.status ?? existing.status) === "PUBLISHED";
  if (willBeOnline && willBePublished && (existing._count?.paperQuestions ?? 0) === 0) {
    throw new ConflictError("Add a question paper to this online exam before publishing it");
  }

  const exam = await mockExamRepository.updateExam(mockExamId, data);
  return formatAdminExam(exam, bookedSlots);
}

async function deleteExam(mockExamIdParam) {
  const mockExamId = parseId(mockExamIdParam, "mock exam ID");
  const exam = await findExamOrThrow(mockExamId);
  const bookedSlots = await bookedSlotsFor(mockExamId);
  if (bookedSlots > 0) {
    throw new ConflictError(
      `This exam has ${bookedSlots} paid booking(s) and cannot be deleted. Close it instead to stop new bookings.`
    );
  }
  await mockExamRepository.deleteExam(mockExamId);
  if (exam.posterImageKey) storageService.deleteFile(exam.posterImageKey);
  return { mockExamId };
}

async function listBookings(mockExamIdParam, query = {}) {
  const mockExamId = parseId(mockExamIdParam, "mock exam ID");
  const event = await findExamOrThrow(mockExamId);
  const status = query.status ? String(query.status).toUpperCase() : undefined;
  if (status && !BOOKING_STATUSES.includes(status)) {
    throw new BadRequestError(`Status must be one of ${BOOKING_STATUSES.join(", ")}`);
  }
  const search = query.search ? String(query.search).trim().slice(0, 100) : undefined;
  const bookings = await mockExamRepository.listBookings(mockExamId, { status, search });
  return bookings.map((b) => formatAdminBooking(b, event));
}

async function uploadPoster(mockExamIdParam, file) {
  const mockExamId = parseId(mockExamIdParam, "mock exam ID");
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new BadRequestError("A poster image file is required (form field 'poster')");
  }
  const detected = detectSlipFileType(file.buffer);
  if (!detected || !ALLOWED_POSTER_MIMES.includes(detected.mime)) {
    throw new BadRequestError("Poster must be a JPEG, PNG or WebP image");
  }

  const exam = await findExamOrThrow(mockExamId);
  const { key } = await storageService.uploadFile({
    buffer: file.buffer,
    originalname: `poster.${detected.ext}`,
    mimetype: detected.mime,
    folder: POSTER_FOLDER,
  });

  let updated;
  try {
    updated = await mockExamRepository.updateExam(mockExamId, { posterImageKey: key });
  } catch (err) {
    await storageService.deleteFile(key);
    throw err;
  }
  if (exam.posterImageKey && exam.posterImageKey !== key) storageService.deleteFile(exam.posterImageKey);

  return formatAdminExam(updated, await bookedSlotsFor(mockExamId));
}

async function removePoster(mockExamIdParam) {
  const mockExamId = parseId(mockExamIdParam, "mock exam ID");
  const exam = await findExamOrThrow(mockExamId);
  const updated = await mockExamRepository.updateExam(mockExamId, { posterImageKey: null });
  if (exam.posterImageKey) storageService.deleteFile(exam.posterImageKey);
  return formatAdminExam(updated, await bookedSlotsFor(mockExamId));
}

async function resendConfirmation(mockExamIdParam, bookingIdParam) {
  const mockExamId = parseId(mockExamIdParam, "mock exam ID");
  const bookingId = parseId(bookingIdParam, "booking ID");
  const booking = await mockExamRepository.findBookingById(bookingId);
  if (!booking || booking.mockExamId !== mockExamId) throw new NotFoundError("Booking not found");
  if (booking.status !== "PAID") throw new ConflictError("Only paid bookings have a confirmation to send");

  const result = await sendConfirmationEmail(booking);
  if (!result.sent) throw new ConflictError(`The email could not be sent: ${result.error || "unknown error"}`);
  const fresh = await mockExamRepository.findBookingById(bookingId);
  return formatAdminBooking(fresh, fresh.mockExam);
}

/** Email the WhatsApp group link to everyone holding a confirmed seat */
async function sendGroupLink(mockExamIdParam) {
  const mockExamId = parseId(mockExamIdParam, "mock exam ID");
  const exam = await findExamOrThrow(mockExamId);
  if (!exam.whatsappGroupUrl) throw new ConflictError("This mock exam has no WhatsApp group link yet");
  const bookings = await mockExamRepository.listBookings(mockExamId, { status: "PAID" });
  return groupInviteService.sendInvites(
    bookings.map((b) => ({ email: b.email, fullName: [b.firstName, b.lastName].filter(Boolean).join(" ") })),
    { groupLabel: exam.title, whatsappUrl: exam.whatsappGroupUrl }
  );
}

/** Email an unpaid booking its "pay now" link again */
async function sendPaymentLink(mockExamIdParam, bookingIdParam) {
  const mockExamId = parseId(mockExamIdParam, "mock exam ID");
  const bookingId = parseId(bookingIdParam, "booking ID");
  const booking = await mockExamRepository.findBookingById(bookingId);
  if (!booking || booking.mockExamId !== mockExamId) throw new NotFoundError("Booking not found");
  if (booking.status === "PAID") throw new ConflictError("This booking is already paid");
  assertBookable(booking.mockExam, await bookedSlotsFor(mockExamId));

  const result = await sendPaymentRequestEmail(booking);
  if (!result.sent) throw new ConflictError(`The email could not be sent: ${result.error || "unknown error"}`);
  return formatAdminBooking(booking, booking.mockExam);
}

// ── Public / student ────────────────────────────────────────────────────────

/** Published exams that have not happened yet, soonest first */
async function listPublicExams() {
  const exams = await mockExamRepository.listExams({ status: "PUBLISHED", upcomingOnly: true });
  const counts = await mockExamRepository.countPaidBookings(exams.map((e) => e.mockExamId));
  return exams.map((exam) => formatPublicExam(exam, counts.get(exam.mockExamId) || 0));
}

async function getPublicExam(mockExamIdParam) {
  const mockExamId = parseId(mockExamIdParam, "mock exam ID");
  const exam = await mockExamRepository.findExamById(mockExamId);
  if (!exam || exam.status !== "PUBLISHED") throw new NotFoundError("Mock exam not found");
  return formatPublicExam(exam, await bookedSlotsFor(mockExamId));
}

async function getPosterUrl(mockExamIdParam) {
  const mockExamId = parseId(mockExamIdParam, "mock exam ID");
  const exam = await mockExamRepository.findExamById(mockExamId);
  if (!exam || !exam.posterImageKey) throw new NotFoundError("Poster not found");
  return storageService.getSignedDownloadUrl({ key: exam.posterImageKey, inline: true });
}

/**
 * The LMS student's view: upcoming exams, the seats they already hold, and
 * registrations still waiting for payment (one per exam, the latest).
 */
async function listStudentExams(studentId) {
  const [exams, paid, open] = await Promise.all([
    listPublicExams(),
    mockExamRepository.listStudentPaidBookings(studentId),
    mockExamRepository.listStudentOpenBookings(studentId),
  ]);

  const paidExamIds = new Set(paid.map((b) => b.mockExamId));
  const pending = [];
  const seen = new Set();
  for (const booking of open) {
    if (paidExamIds.has(booking.mockExamId) || seen.has(booking.mockExamId)) continue;
    seen.add(booking.mockExamId);
    pending.push(booking);
  }

  const counts = await mockExamRepository.countPaidBookings([
    ...new Set([...paid, ...pending].map((b) => b.mockExamId)),
  ]);
  return {
    exams,
    myBookings: paid.map((b) => formatBooking(b, counts.get(b.mockExamId) || 0)),
    pendingBookings: pending.map((b) => formatBooking(b, counts.get(b.mockExamId) || 0)),
  };
}

function assertBookable(exam, bookedSlots) {
  if (exam.status !== "PUBLISHED") throw new ConflictError("Bookings for this exam are closed");
  if (hasEnded(exam)) throw new ConflictError("This exam has already taken place");
  if (bookedSlots >= exam.totalSlots) throw new ConflictError("Sorry, this exam is fully booked");
}

/**
 * The registration form. A booking does not hold a seat until it is paid.
 * @param {string|number} mockExamIdParam
 * @param {object} body - firstName, lastName, email, phone
 * @param {{studentId?: number|null}} [options] - set for LMS bookings
 */
async function createBooking(mockExamIdParam, body, { studentId = null } = {}) {
  const mockExamId = parseId(mockExamIdParam, "mock exam ID");
  const form = parseBookingForm(body);
  const exam = await mockExamRepository.findExamById(mockExamId);
  if (!exam || exam.status === "DRAFT") throw new NotFoundError("Mock exam not found");

  assertBookable(exam, await bookedSlotsFor(mockExamId));

  if (await mockExamRepository.findPaidBookingByEmail(mockExamId, form.email)) {
    throw new ConflictError("This email address already has a confirmed slot for this exam");
  }

  // Registering again before paying reuses the earlier registration, so the
  // admin sees one row per candidate and the old "pay now" link keeps working.
  const existing = await mockExamRepository.findOpenBooking(mockExamId, form.email, studentId);
  const fields = { ...form, amount: exam.price, currencyCode: exam.currencyCode };
  let booking = existing
    ? await mockExamRepository.updateBooking(existing.bookingId, { ...fields, status: "PENDING" })
    : await mockExamRepository.createBooking({
        ...fields,
        mockExamId,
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

  return formatBooking(booking, await bookedSlotsFor(mockExamId));
}

/** Where a candidate pays for their booking: the site they registered on */
function paymentLink(booking) {
  return booking.source === "LMS"
    ? `${FRONTEND_URL.replace(/\/$/, "")}/student/mock-exams?pay=${booking.reference}`
    : `${WEBSITE_URL}/exams/booking?ref=${booking.reference}`;
}

async function findBookingForCaller(reference, { studentId = null } = {}) {
  if (typeof reference !== "string" || !/^[0-9a-f-]{36}$/i.test(reference)) {
    throw new NotFoundError("Booking not found");
  }
  const booking = await mockExamRepository.findBookingByReference(reference);
  // An LMS student may only see bookings made from their own account
  if (!booking || (studentId && booking.studentId !== studentId)) throw new NotFoundError("Booking not found");
  return booking;
}

async function getBooking(reference, options) {
  const booking = await findBookingForCaller(reference, options);
  return formatBooking(booking, await bookedSlotsFor(booking.mockExamId));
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

  assertBookable(booking.mockExam, await bookedSlotsFor(booking.mockExamId));
  if (await mockExamRepository.findPaidBookingByEmail(booking.mockExamId, booking.email)) {
    throw new ConflictError("This email address already has a confirmed slot for this exam");
  }

  const orderId = `MX${booking.bookingId}T${Date.now().toString().slice(-10)}`;
  const { sessionId } = await mpgsService.createCheckoutSession({
    orderId,
    amount: Number(booking.amount),
    currency: booking.currencyCode,
    description: `Mock exam: ${booking.mockExam.title}`,
    reference: `MOCK-${booking.bookingId}`,
    returnUrl: returnUrl.toString(),
    merchantSiteUrl: returnUrl.origin,
    customer: { email: booking.email, firstName: booking.firstName, lastName: booking.lastName, phone: booking.phone },
  });

  booking = await mockExamRepository.updateBooking(booking.bookingId, { orderId, status: "PENDING" });
  return {
    sessionId,
    checkoutScriptUrl: mpgsService.checkoutScriptUrl(),
    booking: formatBooking(booking, await bookedSlotsFor(booking.mockExamId)),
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
  return formatBooking(booking, await bookedSlotsFor(booking.mockExamId));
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
        `[mock-exam] booking ${booking.bookingId}: gateway amount ${order.amount} ${order.currency} does not match ${booking.amount} ${booking.currencyCode}`
      );
      return booking;
    }
    return completePaidBooking(booking.bookingId);
  }

  if (order.isFailed && booking.status !== "FAILED") {
    return mockExamRepository.updateBooking(booking.bookingId, { status: "FAILED" });
  }
  return booking;
}

/** Give the booking its seat and send the confirmation (once) */
async function completePaidBooking(bookingId) {
  const { booking, newlyPaid } = await mockExamRepository.confirmBookingPaid(bookingId);
  if (newlyPaid) {
    if (booking.slotNumber > booking.mockExam.totalSlots) {
      // Two candidates paid for the last seat at the same moment
      console.warn(
        `[mock-exam] exam ${booking.mockExamId} is over capacity: booking ${booking.bookingId} received slot ${booking.slotNumber} of ${booking.mockExam.totalSlots}`
      );
    }
    await sendConfirmationEmail(booking);
    return mockExamRepository.findBookingById(bookingId);
  }
  return booking;
}

async function sendPaymentRequestEmail(booking) {
  return emailService.sendMockExamPaymentRequest({
    to: booking.email,
    fullName: [booking.firstName, booking.lastName].filter(Boolean).join(" "),
    examTitle: booking.mockExam.title,
    examDate: booking.mockExam.examDate,
    venue: booking.mockExam.venue,
    amount: Number(booking.amount),
    currencyCode: booking.currencyCode,
    reference: booking.reference,
    payUrl: paymentLink(booking),
  });
}

async function sendConfirmationEmail(booking) {
  const event = booking.mockExam;

  // A guest from the website has no LMS login: an online session is joined through a personal link
  // in this email. Issuing it here means a re-sent confirmation always carries a working link
  // (the old one stops working, so a link that leaked can be replaced).
  let passUrl = null;
  if (eventPassService.isPassEligible(booking, event)) {
    ({ url: passUrl } = await eventPassService.issuePass("mock_exam", booking.bookingId));
  }

  const result = await emailService.sendMockExamBookingConfirmation({
    to: booking.email,
    fullName: [booking.firstName, booking.lastName].filter(Boolean).join(" "),
    examTitle: event.title,
    slotNumber: booking.slotNumber,
    examDate: event.examDate,
    venue: event.venue,
    amount: Number(booking.amount),
    currencyCode: booking.currencyCode,
    reference: booking.reference,
    joinUrl: booking.source === "LMS" ? event.joinUrl : null,
    passUrl,
    onlineExam: event.onlineExam,
    examDurationMins: event.examDurationMins ?? null,
    whatsappUrl: event.whatsappGroupUrl || undefined,
  });
  if (result.sent) {
    await mockExamRepository.updateBooking(booking.bookingId, { emailSentAt: new Date() });
  }
  return result;
}

/** Switch a guest's personal session link off or on (admin). The link is kept either way. */
async function setPassRevoked(mockExamIdParam, bookingIdParam, revoked) {
  const mockExamId = parseId(mockExamIdParam, "mock exam ID");
  const bookingId = parseId(bookingIdParam, "booking ID");
  const booking = await mockExamRepository.findBookingById(bookingId);
  if (!booking || booking.mockExamId !== mockExamId) throw new NotFoundError("Booking not found");
  if (!booking.passTokenHash) {
    throw new ConflictError("This booking has no session link yet. Send the confirmation to issue one.");
  }
  await eventPassService.setRevoked("mock_exam", bookingId, revoked);
  const fresh = await mockExamRepository.findBookingById(bookingId);
  return formatAdminBooking(fresh, fresh.mockExam);
}

const deactivatePass = (a, b) => setPassRevoked(a, b, true);
const reactivatePass = (a, b) => setPassRevoked(a, b, false);

/**
 * A guest who lost their email asks for their session link again. The new link goes only to
 * the email on the booking, so knowing the booking reference reveals nothing.
 */
async function resendPassByReference(reference) {
  if (typeof reference !== "string" || !/^[0-9a-f-]{36}$/i.test(reference)) throw new NotFoundError("Booking not found");
  const booking = await mockExamRepository.findBookingByReference(reference);
  if (!booking) throw new NotFoundError("Booking not found");
  const event = booking.mockExam;
  if (!eventPassService.isPassEligible(booking, event)) {
    throw new ConflictError("This booking does not have an online session link");
  }
  if (booking.passRevokedAt) throw new ConflictError("This session link has been switched off. Please contact us.");
  if (new Date() > eventPassService.eventWindow("mock_exam", event).expiresAt) {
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
  listExams,
  getExam,
  createExam,
  updateExam,
  deleteExam,
  listBookings,
  uploadPoster,
  removePoster,
  resendConfirmation,
  sendPaymentLink,
  sendGroupLink,
  deactivatePass,
  reactivatePass,
  resendPassByReference,
  listPublicExams,
  getPublicExam,
  getPosterUrl,
  listStudentExams,
  createBooking,
  getBooking,
  startCheckout,
  verifyBooking,
};
