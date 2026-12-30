const repository = require("../repositories/unpaidRegistration.repository");
const courseRegistrationRepository = require("../repositories/courseRegistration.repository");
const workshopRepository = require("../repositories/workshop.repository");
const courseRegistrationService = require("./courseRegistration.service");
const workshopService = require("./workshop.service");
const bankTransferEmails = require("./bankTransferEmails.service");
const { PLAN_NAMES } = require("../utils/registrationInstallments");
const { isSideRunning, sideFor } = require("../utils/bundlePricing");
const { AppError, BadRequestError, ConflictError, NotFoundError } = require("../utils/errors");

/**
 * People who registered on the website (or for a workshop in the LMS) and have not sent a bank
 * slip, and the reminder email an admin can send them. Once a slip is sent the registration
 * moves to Bank Slips.
 */
const TYPES = ["COURSE", "WORKSHOP"];
const WAIT_MINUTES = 10;

const titleCase = (text) => text.charAt(0) + text.slice(1).toLowerCase();

function toDto(row) {
  return {
    type: row.type,
    id: row.id,
    fullName: [row.first_name, row.last_name].filter(Boolean).join(" "),
    email: row.email,
    phone: row.phone,
    title: row.title,
    isBundle: row.is_bundle,
    /** "Course A + Course B", for a bundle */
    bundleCourses: row.bundle_courses,
    option: row.format ? `${titleCase(row.format)} · ${titleCase(row.mode)}` : null,
    scheduleLabel: row.schedule_label,
    paymentPlanName: row.payment_type ? PLAN_NAMES[row.payment_type] : null,
    /** What they have to pay now: the whole fee, or the first installment */
    amount: Number(row.amount),
    /** What they were asked for when they registered, when the price has changed since */
    previousAmount: null,
    currencyCode: row.currency_code,
    /** They sent a slip and it was not accepted */
    slipRejected: row.slip_rejected,
    registeredAt: row.created_at,
    eventDate: row.event_date,
    lastReminderAt: row.last_reminder_at,
    reminderCount: row.reminder_count,
    /** Why they can no longer pay; null when a reminder can be sent */
    blockedReason: row.blocked_reason,
  };
}

/**
 * Rows as the admin sees them, at today's price: an early bird price that ended since someone
 * registered is no longer what they owe. A bundle is only sold at its offer price, so its
 * registration can no longer be paid once the offer ends.
 */
async function present(rows) {
  const bundles = new Map(
    (await repository.findBundles([...new Set(rows.map((r) => r.bundle_id).filter(Boolean))])).map((b) => [b.bundleId, b])
  );
  const quotes = new Map();
  const quoteFor = (row) => {
    const key = [row.course_id, row.format, row.mode, row.payment_type].join("|");
    if (!quotes.has(key)) {
      quotes.set(
        key,
        courseRegistrationService.quoteForCourse(row.course_id, { format: row.format, mode: row.mode }, row.payment_type).then(
          (price) => ({ price }),
          (err) => {
            if (err instanceof AppError) return { reason: "This study option is no longer offered" };
            throw err;
          }
        )
      );
    }
    return quotes.get(key);
  };

  return Promise.all(
    rows.map(async (row) => {
      const dto = toDto(row);
      if (dto.blockedReason || row.type !== "COURSE") return dto;
      if (row.is_bundle) {
        const bundle = bundles.get(row.bundle_id);
        if (!bundle || !isSideRunning(bundle, sideFor(row.payment_type))) dto.blockedReason = "Bundle offer has ended";
        return dto;
      }
      const { price, reason } = await quoteFor(row);
      if (reason) dto.blockedReason = reason;
      else if (price.firstPaymentAmount !== dto.amount) {
        dto.previousAmount = dto.amount;
        dto.amount = price.firstPaymentAmount;
      }
      return dto;
    })
  );
}

/** GET /api/admin/unpaid-registrations?type=COURSE|WORKSHOP&search=&page=&limit= */
async function listUnpaid(query = {}) {
  const type = query.type ? String(query.type).toUpperCase() : null;
  if (type && !TYPES.includes(type)) throw new BadRequestError(`Type must be one of ${TYPES.join(", ")}`);
  const page = Math.min(100000, Math.max(1, Number.parseInt(query.page, 10) || 1));
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 20));
  const search = query.search ? String(query.search).trim().slice(0, 100) : "";
  const { items, counts } = await repository.list({ type, search, skip: (page - 1) * limit, take: limit });
  const byType = Object.fromEntries(TYPES.map((t) => [t, counts[t] || 0]));
  const total = type ? byType[type] : TYPES.reduce((sum, t) => sum + byType[t], 0);
  return {
    items: await present(items),
    counts: byType,
    pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

/** The reminder for a course or bundle registration; saves today's price so the payment page matches it */
async function courseEmail(row) {
  let reg = await courseRegistrationRepository.findById(row.id);
  const group = await courseRegistrationService.bundleGroupOf(reg);
  if (!group) {
    const price = await courseRegistrationService.quoteForCourse(reg.courseId, { format: reg.format, mode: reg.mode }, reg.paymentType);
    reg = await courseRegistrationRepository.update(reg.registrationId, price);
  }
  const totals = group
    ? courseRegistrationService.bundleTotals(group)
    : { amount: Number(reg.amount), amountDueNow: Number(reg.firstPaymentAmount ?? reg.amount) };
  return {
    kindLabel: group ? "Course bundle" : "Course",
    itemLabel: group ? courseRegistrationService.bundleLabel(group) : courseRegistrationService.courseLabel(reg),
    extraRows: [
      ...(reg.scheduleLabel ? [["Schedule", reg.scheduleLabel]] : []),
      ...(reg.paymentType && reg.paymentType !== "FULL_PAYMENT"
        ? [["Payment plan", `${PLAN_NAMES[reg.paymentType]} (total ${reg.currencyCode} ${totals.amount.toLocaleString("en-US")})`]]
        : []),
    ],
    amount: totals.amountDueNow,
    reference: reg.reference,
    uploadUrl: courseRegistrationService.payLink(reg),
  };
}

async function workshopEmail(row) {
  const booking = await workshopRepository.findBookingById(row.id);
  return {
    kindLabel: "Workshop",
    itemLabel: booking.workshop.title,
    extraRows: [
      ["Date", new Date(booking.workshop.startsAt).toLocaleString("en-GB", { timeZone: "Asia/Colombo", dateStyle: "full", timeStyle: "short" })],
      ["Venue", booking.workshop.venue],
    ],
    amount: Number(booking.amount),
    reference: booking.reference,
    uploadUrl: workshopService.paymentLink(booking),
  };
}

/**
 * POST /api/admin/unpaid-registrations/:type/:id/reminder - email one person how to pay and
 * where to upload the slip.
 */
async function sendReminder(typeParam, idParam) {
  const type = String(typeParam).toUpperCase();
  const id = Number(idParam);
  if (!TYPES.includes(type) || !Number.isInteger(id) || id <= 0 || id > 2147483647) {
    throw new NotFoundError("Registration not found");
  }
  const row = await repository.find(type, id);
  if (!row) throw new ConflictError("This registration is already paid, or its bank slip is waiting in Bank Slips");
  const [dto] = await present([row]);
  if (dto.blockedReason) throw new ConflictError(`No reminder sent: ${dto.blockedReason.toLowerCase()}`);

  const now = new Date();
  if (!(await repository.claimReminder(type, id, { now, since: new Date(now.getTime() - WAIT_MINUTES * 60000) }))) {
    throw new ConflictError(`A reminder was sent in the last ${WAIT_MINUTES} minutes`);
  }
  try {
    const email = await (type === "COURSE" ? courseEmail(row) : workshopEmail(row));
    const result = await bankTransferEmails.sendRegistrationReminder({
      to: dto.email,
      fullName: dto.fullName,
      currencyCode: dto.currencyCode,
      slipRejected: dto.slipRejected,
      ...email,
    });
    if (!result.sent) throw new AppError("The email could not be sent. Please try again.", 502);
  } catch (err) {
    await repository.releaseReminder(type, id, { now, previous: row.last_reminder_at });
    throw err;
  }
  return { sent: true, email: dto.email };
}

module.exports = { listUnpaid, sendReminder, countUnpaid: repository.count };
