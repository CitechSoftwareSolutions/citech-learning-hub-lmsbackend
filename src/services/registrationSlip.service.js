const prisma = require("../config/db");
const slipStorage = require("./slipStorage.service");
const courseRegistrationService = require("./courseRegistration.service");
const courseBundleService = require("./courseBundle.service");
const workshopService = require("./workshop.service");
const bankTransferEmails = require("./bankTransferEmails.service");
const { detectSlipFileType } = require("../utils/fileSignature");
const { maxSlipBytes, BANK_TRANSFER_METHOD } = require("../config/paymentConstants");
const { FRONTEND_URL, WEBSITE_URL, REGISTRATION_NOTIFY_EMAIL } = require("../config/env");
const { AppError, BadRequestError, NotFoundError, ConflictError } = require("../utils/errors");

/**
 * Bank slips sent by people registering for a course on the website, or booking a paid
 * workshop (on the website or in the LMS). Payment is by bank transfer only:
 *
 *   upload  - the candidate sends a photo or PDF of the slip; it waits for review, and the
 *             candidate and the admin are emailed.
 *   approve - an admin approves it in Bank Slips: the course registration is completed (LMS
 *             account, enrollment, payment, welcome email) or the workshop seat confirmed
 *             (seat number, LMS login, confirmation email).
 *   reject  - the candidate is emailed the reason and a link to send a new slip.
 */

const KINDS = { COURSE: "COURSE_REGISTRATION", WORKSHOP: "WORKSHOP_BOOKING" };
const STATUSES = ["PENDING", "APPROVED", "REJECTED"];
const MAX_NOTE = 500;

const fullNameOf = (x) => [x.firstName, x.lastName].filter(Boolean).join(" ");
const reviewUrl = () => `${FRONTEND_URL.replace(/\/$/, "")}/admin/payment-slips?tab=registrations`;

function deliver(label, send) {
  Promise.resolve()
    .then(send)
    .then((r) => {
      if (r && r.sent === false) console.error(`[registration-slip] ${label} email not sent: ${r.error}`);
    })
    .catch((err) => console.error(`[registration-slip] ${label} email failed:`, err.message));
}

function parseId(value, label) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestError(`Invalid ${label}`);
  return id;
}

function cleanNote(value, label = "Note") {
  const text = value === undefined || value === null ? "" : String(value).trim();
  if (text.length > MAX_NOTE) throw new BadRequestError(`${label} must be at most ${MAX_NOTE} characters`);
  return text || null;
}

/** Check the file by its bytes and keep it in private storage */
async function storeFile(file) {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new BadRequestError("Please choose your bank slip (a JPG, PNG, WEBP or PDF file)");
  }
  if (file.buffer.length > maxSlipBytes()) {
    throw new AppError(`The slip is too large. The limit is ${maxSlipBytes() / (1024 * 1024)}MB`, 413);
  }
  const type = detectSlipFileType(file.buffer);
  if (!type) throw new AppError("Only JPG, PNG, WEBP or PDF files can be uploaded as a bank slip", 415);
  const fileKey = await slipStorage.saveSlip({ buffer: file.buffer, ext: type.ext, mime: type.mime });
  const fileName = String(file.originalname || `slip.${type.ext}`)
    .replace(/[^\w.\- ]+/g, "_")
    .slice(0, 120);
  return { fileKey, fileName, mimeType: type.mime, fileSize: file.buffer.length };
}

async function assertNoPendingSlip(where) {
  const pending = await prisma.registrationSlip.findFirst({ where: { ...where, status: "PENDING" }, select: { slipId: true } });
  if (pending) throw new ConflictError("Your slip is already waiting for approval. You will get an email once it is checked.");
}

async function createSlip(data, stored) {
  try {
    return await prisma.registrationSlip.create({ data: { ...data, ...stored } });
  } catch (err) {
    await slipStorage.deleteSlip(stored.fileKey);
    throw err;
  }
}

// ── Upload ─────────────────────────────────────────────────────────────────

/** The website candidate uploads the slip for their course registration */
async function uploadForRegistration(reference, file, body = {}) {
  const found = await courseRegistrationService.findOrThrow(reference);
  const group = await courseRegistrationService.bundleGroupOf(found);
  if (group) return uploadForBundle(group, file, body);
  const reg = found;
  if (reg.status === "PAID") throw new ConflictError("This registration is already confirmed");
  await assertNoPendingSlip({ courseRegistrationId: reg.registrationId });
  const note = cleanNote(body.note);
  const stored = await storeFile(file);
  await createSlip(
    {
      kind: KINDS.COURSE,
      courseRegistrationId: reg.registrationId,
      amount: reg.firstPaymentAmount ?? reg.amount,
      currencyCode: reg.currencyCode,
      note,
    },
    stored
  );
  // The time of payment keeps an offer price that ends while the slip waits for review
  await prisma.courseRegistration.update({
    where: { registrationId: reg.registrationId },
    data: { checkoutAt: new Date(), status: "PENDING" },
  });

  const itemLabel = courseRegistrationService.courseLabel(reg);
  deliver("slip received", () =>
    bankTransferEmails.sendSlipReceived({
      to: reg.email,
      fullName: fullNameOf(reg),
      itemLabel,
      kindLabel: "Course",
      amount: Number(reg.firstPaymentAmount ?? reg.amount),
      currencyCode: reg.currencyCode,
      reference: reg.reference,
      statusUrl: courseRegistrationService.payLink(reg),
    })
  );
  deliver("admin notice", () =>
    bankTransferEmails.sendSlipAdminNotice({
      to: REGISTRATION_NOTIFY_EMAIL,
      candidate: `${fullNameOf(reg)} <${reg.email}>`,
      itemLabel,
      kindLabel: "Course",
      amount: Number(reg.firstPaymentAmount ?? reg.amount),
      currencyCode: reg.currencyCode,
      reviewUrl: reviewUrl(),
    })
  );
  return courseRegistrationService.getRegistration(reg.reference);
}

/** One slip for a whole bundle purchase: kept on the lead registration, for the bundle's total due now */
async function uploadForBundle(group, file, body = {}) {
  const lead = group[0];
  if (group.every((r) => r.status === "PAID")) throw new ConflictError("This registration is already confirmed");
  await courseBundleService.assertPayable(group);
  await assertNoPendingSlip({ courseRegistrationId: lead.registrationId });
  const note = cleanNote(body.note);
  const totals = courseRegistrationService.bundleTotals(group);
  const stored = await storeFile(file);
  await createSlip(
    {
      kind: KINDS.COURSE,
      courseRegistrationId: lead.registrationId,
      amount: totals.amountDueNow,
      currencyCode: lead.currencyCode,
      note,
    },
    stored
  );
  await prisma.courseRegistration.updateMany({
    where: { bundleGroup: lead.bundleGroup, status: { not: "PAID" } },
    data: { checkoutAt: new Date(), status: "PENDING" },
  });

  const itemLabel = courseRegistrationService.bundleLabel(group);
  deliver("slip received", () =>
    bankTransferEmails.sendSlipReceived({
      to: lead.email,
      fullName: fullNameOf(lead),
      itemLabel,
      kindLabel: "Course bundle",
      amount: totals.amountDueNow,
      currencyCode: lead.currencyCode,
      reference: lead.reference,
      statusUrl: courseRegistrationService.payLink(lead),
    })
  );
  deliver("admin notice", () =>
    bankTransferEmails.sendSlipAdminNotice({
      to: REGISTRATION_NOTIFY_EMAIL,
      candidate: `${fullNameOf(lead)} <${lead.email}>`,
      itemLabel,
      kindLabel: "Course bundle",
      amount: totals.amountDueNow,
      currencyCode: lead.currencyCode,
      reviewUrl: reviewUrl(),
    })
  );
  return courseRegistrationService.getRegistration(lead.reference);
}

/**
 * The candidate uploads the slip for a paid workshop booking (from the website, or from the
 * LMS when studentId is given: then only their own bookings).
 */
async function uploadForWorkshopBooking(reference, file, body = {}, { studentId = null } = {}) {
  const booking = await workshopService.findBookingForCaller(reference, { studentId });
  if (booking.status === "PAID") throw new ConflictError("This booking is already confirmed");
  if (!(Number(booking.amount) > 0)) throw new BadRequestError("This workshop is free: there is nothing to pay");
  workshopService.assertBookable(booking.workshop, await workshopService.bookedSlotsFor(booking.workshopId));
  await assertNoPendingSlip({ workshopBookingId: booking.bookingId });
  const note = cleanNote(body.note);
  const stored = await storeFile(file);
  await createSlip(
    {
      kind: KINDS.WORKSHOP,
      workshopBookingId: booking.bookingId,
      amount: booking.amount,
      currencyCode: booking.currencyCode,
      note,
    },
    stored
  );
  await prisma.workshopBooking.update({ where: { bookingId: booking.bookingId }, data: { status: "PENDING" } });

  deliver("slip received", () =>
    bankTransferEmails.sendSlipReceived({
      to: booking.email,
      fullName: fullNameOf(booking),
      itemLabel: booking.workshop.title,
      kindLabel: "Workshop",
      amount: Number(booking.amount),
      currencyCode: booking.currencyCode,
      reference: booking.reference,
      statusUrl: workshopService.paymentLink(booking),
    })
  );
  deliver("admin notice", () =>
    bankTransferEmails.sendSlipAdminNotice({
      to: REGISTRATION_NOTIFY_EMAIL,
      candidate: `${fullNameOf(booking)} <${booking.email}>`,
      itemLabel: booking.workshop.title,
      kindLabel: "Workshop",
      amount: Number(booking.amount),
      currencyCode: booking.currencyCode,
      reviewUrl: reviewUrl(),
    })
  );
  return workshopService.getBooking(booking.reference, { studentId });
}

// ── Admin ──────────────────────────────────────────────────────────────────

const INCLUDE = {
  courseRegistration: {
    include: {
      course: { select: { courseId: true, courseName: true } },
      bundle: { select: { bundleId: true, title: true, courses: { select: { course: { select: { courseName: true } } } } } },
    },
  },
  workshopBooking: { include: { workshop: { select: { workshopId: true, title: true, startsAt: true } } } },
  reviewer: { select: { userId: true, fullName: true } },
};

function toAdminDto(slip) {
  const reg = slip.courseRegistration;
  const booking = slip.workshopBooking;
  const who = reg || booking;
  return {
    slipId: slip.slipId,
    kind: slip.kind,
    status: slip.status,
    amount: Number(slip.amount),
    currencyCode: slip.currencyCode,
    fileName: slip.fileName,
    mimeType: slip.mimeType,
    fileSize: slip.fileSize,
    note: slip.note,
    uploadedAt: slip.uploadedAt,
    reviewedAt: slip.reviewedAt,
    reviewNote: slip.reviewNote,
    reviewedBy: slip.reviewer ? { userId: slip.reviewer.userId, fullName: slip.reviewer.fullName } : null,
    candidate: who
      ? { fullName: fullNameOf(who), email: who.email, phone: who.phone ?? null }
      : { fullName: null, email: null, phone: null },
    item: reg?.bundleGroup
      ? {
          type: "Bundle",
          title: reg.bundle?.title ?? "Course bundle",
          detail: `${(reg.bundle?.courses || []).map((c) => c.course.courseName).sort().join(" + ")} · ${reg.format === "PHYSICAL" ? "Physical" : "Online"} · ${reg.mode === "INDIVIDUAL" ? "Individual" : "Group"}`,
          reference: reg.reference,
          status: reg.status,
        }
      : reg
      ? { type: "Course", title: reg.course?.courseName ?? "Course", detail: `${reg.format === "PHYSICAL" ? "Physical" : "Online"} · ${reg.mode === "INDIVIDUAL" ? "Individual" : "Group"}`, reference: reg.reference, status: reg.status }
      : booking
        ? { type: "Workshop", title: booking.workshop?.title ?? "Workshop", detail: booking.workshop?.startsAt ?? null, reference: booking.reference, status: booking.status }
        : null,
  };
}

async function listForAdmin(query = {}) {
  const status = query.status && query.status !== "ALL" ? String(query.status).toUpperCase() : null;
  if (status && !STATUSES.includes(status)) throw new BadRequestError("Unknown status");
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 20));
  const search = query.search ? String(query.search).trim().slice(0, 100) : "";
  const where = {
    ...(status ? { status } : {}),
    ...(search
      ? {
          OR: [
            { courseRegistration: { OR: [{ email: { contains: search, mode: "insensitive" } }, { firstName: { contains: search, mode: "insensitive" } }, { lastName: { contains: search, mode: "insensitive" } }] } },
            { workshopBooking: { OR: [{ email: { contains: search, mode: "insensitive" } }, { firstName: { contains: search, mode: "insensitive" } }, { lastName: { contains: search, mode: "insensitive" } }] } },
          ],
        }
      : {}),
  };
  const [items, total, pending] = await Promise.all([
    prisma.registrationSlip.findMany({
      where,
      include: INCLUDE,
      orderBy: [{ status: "asc" }, { uploadedAt: "desc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.registrationSlip.count({ where }),
    prisma.registrationSlip.count({ where: { status: "PENDING" } }),
  ]);
  return {
    items: items.map(toAdminDto),
    pendingCount: pending,
    pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

async function loadSlip(slipId) {
  const slip = await prisma.registrationSlip.findUnique({ where: { slipId: parseId(slipId, "slip id") }, include: INCLUDE });
  if (!slip) throw new NotFoundError("Slip not found");
  return slip;
}

async function getFile(slipId) {
  const slip = await loadSlip(slipId);
  const buffer = await slipStorage.readSlip(slip.fileKey);
  return { buffer, mimeType: slip.mimeType, fileName: slip.fileName };
}

/** Approve: complete the registration or confirm the workshop seat */
async function approve(slipId, adminUserId) {
  const slip = await loadSlip(slipId);
  if (slip.status !== "PENDING") throw new ConflictError(`This slip was already ${slip.status.toLowerCase()}`);

  if (slip.kind === KINDS.WORKSHOP) {
    const booking = slip.workshopBooking;
    if (!booking) throw new NotFoundError("The booking for this slip no longer exists");
    if (booking.status !== "PAID") {
      const workshop = await prisma.workshop.findUnique({ where: { workshopId: booking.workshopId } });
      const booked = await workshopService.bookedSlotsFor(booking.workshopId);
      if (booked >= workshop.totalSlots) {
        throw new ConflictError("The workshop is full. Add seats to the workshop first, or reject the slip and refund the candidate.");
      }
    }
    await markReviewed(slip.slipId, "APPROVED", adminUserId, null);
    await undoReviewOnFailure(slip.slipId, () => workshopService.completePaidBooking(booking.bookingId));
  } else {
    const reg = slip.courseRegistration;
    if (!reg) throw new NotFoundError("The registration for this slip no longer exists");
    await markReviewed(slip.slipId, "APPROVED", adminUserId, null);
    await undoReviewOnFailure(slip.slipId, () =>
      reg.bundleGroup
        ? courseRegistrationService.completePaidBundle(reg.registrationId, {
            paymentMethod: BANK_TRANSFER_METHOD,
            slipId: slip.slipId,
          })
        : courseRegistrationService.completePaidRegistration(reg.registrationId, {
            paymentMethod: BANK_TRANSFER_METHOD,
            transactionRef: `SLIP-R${slip.slipId}`,
          })
    );
  }
  return toAdminDto(await loadSlip(slip.slipId));
}

/** Reject: the candidate is emailed the reason and can send a new slip */
async function reject(slipId, adminUserId, body = {}) {
  const slip = await loadSlip(slipId);
  if (slip.status !== "PENDING") throw new ConflictError(`This slip was already ${slip.status.toLowerCase()}`);
  const reason = cleanNote(body.reason ?? body.reviewNote, "Reason");
  if (!reason || reason.length < 3) throw new BadRequestError("Give a short reason so the candidate knows what to fix");
  await markReviewed(slip.slipId, "REJECTED", adminUserId, reason);

  const reg = slip.courseRegistration;
  const booking = slip.workshopBooking;
  if (reg) {
    deliver("slip rejected", () =>
      bankTransferEmails.sendSlipRejected({
        to: reg.email,
        fullName: fullNameOf(reg),
        itemLabel: reg.bundleGroup ? reg.bundle?.title ?? "Course bundle" : courseRegistrationService.courseLabel(reg),
        kindLabel: reg.bundleGroup ? "Course bundle" : "Course",
        reason,
        reference: reg.reference,
        uploadUrl: courseRegistrationService.payLink(reg),
      })
    );
  } else if (booking) {
    deliver("slip rejected", () =>
      bankTransferEmails.sendSlipRejected({
        to: booking.email,
        fullName: fullNameOf(booking),
        itemLabel: booking.workshop?.title ?? "Workshop",
        kindLabel: "Workshop",
        reason,
        reference: booking.reference,
        uploadUrl: workshopService.paymentLink(booking),
      })
    );
  }
  return toAdminDto(await loadSlip(slip.slipId));
}

/** If completing fails, the slip goes back to waiting so the admin can try again */
async function undoReviewOnFailure(slipId, fn) {
  try {
    return await fn();
  } catch (err) {
    await prisma.registrationSlip.update({
      where: { slipId },
      data: { status: "PENDING", reviewedBy: null, reviewedAt: null, reviewNote: null },
    });
    throw err;
  }
}

async function markReviewed(slipId, status, adminUserId, reviewNote) {
  // Only a slip still waiting can be decided, even if two admins click at once
  const { count } = await prisma.registrationSlip.updateMany({
    where: { slipId, status: "PENDING" },
    data: { status, reviewedBy: adminUserId ?? null, reviewedAt: new Date(), reviewNote },
  });
  if (count === 0) throw new ConflictError("This slip was just reviewed by someone else");
}

module.exports = {
  KINDS,
  uploadForRegistration,
  uploadForWorkshopBooking,
  listForAdmin,
  getFile,
  approve,
  reject,
};
