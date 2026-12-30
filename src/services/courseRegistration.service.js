const crypto = require("crypto");
const batchSchedule = require("./batchSchedule.service");
const bcrypt = require("bcryptjs");
const courseRegistrationRepository = require("../repositories/courseRegistration.repository");
const coursePriceService = require("./coursePrice.service");
const studentService = require("./student.service");
const emailService = require("./email.service");
const bankTransferEmails = require("./bankTransferEmails.service");
const { FRONTEND_URL, WEBSITE_URL, REGISTRATION_NOTIFY_EMAIL } = require("../config/env");
const { PAYMENT_TYPES, PLAN_NAMES, splitFee } = require("../utils/registrationInstallments");
const { BadRequestError, NotFoundError, ConflictError } = require("../utils/errors");

/**
 * Course registrations from the public website, handled entirely here so the
 * website never touches the LMS database.
 *
 *   1. createRegistration - the website's registration form; PENDING, priced from
 *                           the course (offer price while one runs). The bank
 *                           transfer details and an upload link are emailed.
 *   2. The candidate pays by bank transfer and uploads the slip
 *      (registrationSlip.service); an admin reviews it in Bank Slips.
 *   3. completePaidRegistration - on approval the LMS account is created or
 *                           linked, the student enrolled, the payment recorded
 *                           and the emails sent.
 */

const FORMAT_LABELS = { ONLINE: "Online", PHYSICAL: "Physical" };
const MODE_LABELS = { GROUP: "Group", INDIVIDUAL: "Individual" };
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REFERENCE_PATTERN = /^[0-9a-f-]{36}$/i;
const BCRYPT_SALT_ROUNDS = 10;

/**
 * Send an email without making the candidate wait for the mail server; a
 * failure is logged and never undoes the registration or payment.
 */
function deliverInBackground(label, send) {
  Promise.resolve()
    .then(send)
    .then((result) => {
      if (result && result.sent === false) console.error(`[course-registration] ${label} email not sent: ${result.error}`);
    })
    .catch((err) => console.error(`[course-registration] ${label} email failed:`, err.message));
}

// ── Parsing ─────────────────────────────────────────────────────────────────

function cleanText(value, { label, required = false, max = 200 }) {
  if (value === undefined || value === null || String(value).trim() === "") {
    if (required) throw new BadRequestError(`${label} is required`);
    return null;
  }
  const text = String(value).trim();
  if (text.length > max) throw new BadRequestError(`${label} must be at most ${max} characters`);
  return text;
}

function parseCourseId(value) {
  // Accepts 12 or the website's "citech-12"
  const match = /^(?:citech-)?(\d+)$/i.exec(String(value ?? "").trim());
  const id = match ? Number(match[1]) : NaN;
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestError("A valid courseId is required");
  return id;
}

/** "ONLINE_GROUP" (the website's fee key), or separate format and mode */
function parseOption(body) {
  const [format, mode] = body.feeKey
    ? String(body.feeKey).toUpperCase().split("_")
    : [String(body.format || "").toUpperCase(), String(body.mode || "").toUpperCase()];
  if (!FORMAT_LABELS[format] || !MODE_LABELS[mode]) return null;
  return { format, mode };
}

function parseForm(body) {
  const firstName = cleanText(body.firstName, { label: "First name", required: true, max: 100 });
  const lastName = cleanText(body.lastName, { label: "Last name", max: 100 });
  const email = cleanText(body.email, { label: "Email", required: true, max: 200 }).toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new BadRequestError("Enter a valid email address");
  const phone = cleanText(body.phone, { label: "Phone", max: 30 });
  if (phone && !/^[+\d][\d\s()-]{5,}$/.test(phone)) throw new BadRequestError("Enter a valid phone number");

  let dob = null;
  if (body.dob) {
    dob = new Date(body.dob);
    if (Number.isNaN(dob.getTime())) throw new BadRequestError("Enter a valid date of birth");
  }
  const country = cleanText(body.country, { label: "Country", max: 100 });
  const address = cleanText(body.address, { label: "Address", max: 300 });
  return { firstName, lastName, email, phone, dob, country, address };
}

// ── Pricing ─────────────────────────────────────────────────────────────────

/**
 * The price of one study option of a course, right now. Throws when the course
 * cannot be bought online.
 */
/** FULL_PAYMENT, or an installment plan the course allows */
function parsePaymentType(value, course) {
  const type = value ? String(value).toUpperCase() : "FULL_PAYMENT";
  if (!PAYMENT_TYPES.includes(type)) throw new BadRequestError("Choose how you will pay: full fee, 2 installments or monthly");
  if (type !== "FULL_PAYMENT" && !(course?.paymentOptions || []).some((o) => o.paymentType === type)) {
    throw new BadRequestError("This course does not offer that payment plan");
  }
  return type;
}

async function quote(course, option, paymentType = "FULL_PAYMENT") {
  if (!course || course.status !== "ACTIVE") {
    throw new NotFoundError("This course is no longer open for registration");
  }
  if (course.isFree) throw new BadRequestError("This is a free course and needs no registration here");
  const offered = course.deliveryOptions.some((o) => o.format === option.format && o.mode === option.mode);
  if (!offered) {
    throw new BadRequestError("Please select a study option this course offers");
  }

  const result = await coursePriceService.quoteForEnrollment({
    courseId: course.courseId,
    team: `${option.format}_${option.mode}`,
    paymentType,
  });
  if (!(result.price > 0)) {
    throw new BadRequestError("This study option has no price set. Please contact us to enroll.");
  }
  const amount = Math.round(result.price * 100) / 100;
  return {
    amount,
    paymentType,
    firstPaymentAmount: splitFee({ paymentType, total: amount, durationWeeks: course.durationWeeks })[0].amount,
    listPrice: result.fields.listPrice ?? null,
    offerPrice: result.fields.offerPrice ?? null,
    courseOfferId: result.fields.courseOfferId ?? null,
  };
}

/** Today's price of one study option of a course, by course id */
async function quoteForCourse(courseId, option, paymentType) {
  return quote(await courseRegistrationRepository.findCourse(courseId), option, paymentType || "FULL_PAYMENT");
}

// ── Formatting ──────────────────────────────────────────────────────────────

function optionLabel(reg) {
  return `${FORMAT_LABELS[reg.format]} · ${MODE_LABELS[reg.mode]}`;
}

/** Course name, plus the option when the course offers more than one */
function courseLabel(reg) {
  const options = reg.course?.deliveryOptions?.length ?? 0;
  const name = reg.course?.courseName ?? "Course";
  return options > 1 ? `${name} (${optionLabel(reg)})` : name;
}

/** What the candidate (and the website) may see about a registration */
function formatRegistration(reg) {
  return {
    reference: reg.reference,
    status: reg.status,
    courseId: reg.courseId,
    courseName: reg.course?.courseName ?? null,
    courseLabel: courseLabel(reg),
    format: reg.format,
    mode: reg.mode,
    feeKey: `${reg.format}_${reg.mode}`,
    optionLabel: optionLabel(reg),
    /** The schedule chosen, e.g. "Weekends"; null when there was no choice */
    scheduleLabel: reg.scheduleLabel ?? null,
    firstName: reg.firstName,
    lastName: reg.lastName,
    email: reg.email,
    phone: reg.phone,
    amount: Number(reg.amount),
    currencyCode: reg.currencyCode,
    paidAt: reg.paidAt,
    paymentType: reg.paymentType || "FULL_PAYMENT",
    paymentPlanName: PLAN_NAMES[reg.paymentType || "FULL_PAYMENT"],
    /** Due now: the whole fee, or the first installment */
    amountDueNow: Number(reg.firstPaymentAmount ?? reg.amount),
    /** The parts of the fee and when each is due after the registration is confirmed */
    installments: splitFee({ paymentType: reg.paymentType || "FULL_PAYMENT", total: Number(reg.amount), durationWeeks: reg.course?.durationWeeks }),
    /** The latest bank slip sent for it, if any */
    slip: reg.slips?.[0]
      ? {
          status: reg.slips[0].status,
          uploadedAt: reg.slips[0].uploadedAt,
          reviewNote: reg.slips[0].status === "REJECTED" ? reg.slips[0].reviewNote : null,
        }
      : null,
    createdAt: reg.createdAt,
    // Only meaningful once paid: whether payment created a new LMS login
    newAccount: reg.newAccount,
    lmsLoginUrl: `${FRONTEND_URL.replace(/\/$/, "")}/login`,
  };
}

function formatAdminRegistration(reg) {
  return {
    ...formatRegistration(reg),
    registrationId: reg.registrationId,
    country: reg.country,
    address: reg.address,
    websiteUserId: reg.websiteUserId,
    studentId: reg.studentId,
    studentCode: reg.student?.studentCode ?? null,
    enrollmentId: reg.enrollmentId,
    paymentId: reg.paymentId,
    needsAttention: reg.needsAttention,
    bundleId: reg.bundleId ?? null,
    bundleGroup: reg.bundleGroup ?? null,
    bundleTitle: reg.bundle?.title ?? null,
    updatedAt: reg.updatedAt,
  };
}

function payLink(reg) {
  return `${WEBSITE_URL}/register/summary?id=${reg.reference}`;
}

// ── The flow ────────────────────────────────────────────────────────────────

async function findOrThrow(reference) {
  if (typeof reference !== "string" || !REFERENCE_PATTERN.test(reference)) {
    throw new NotFoundError("Registration not found");
  }
  const reg = await courseRegistrationRepository.findByReference(reference);
  if (!reg) throw new NotFoundError("Registration not found");
  return reg;
}

/**
 * The registration form.
 * @param {object} body - courseId, feeKey (or format + mode), firstName, lastName, email,
 *   phone, dob, country, address; optional reference (resume an unpaid registration),
 *   sendPaymentEmail (default true)
 * @param {{websiteUserId?: string|null}} [options] - the website login making it, if any
 */
async function createRegistration(body = {}, { websiteUserId = null } = {}) {
  const courseId = parseCourseId(body.courseId);
  const option = parseOption(body);
  if (!option) throw new BadRequestError("Please select a valid mode of delivery");
  const form = parseForm(body);

  const course = await courseRegistrationRepository.findCourse(courseId);
  const price = await quote(course, option, parsePaymentType(body.paymentType, course));
  // Group places join a batch: the student picks its schedule when the course offers more than one
  const scheduleLabel =
    option.mode === "GROUP"
      ? batchSchedule.pickSchedule(body.scheduleLabel, (await batchSchedule.schedulesFor([courseId])).get(courseId))
      : null;

  if (await courseRegistrationRepository.isEmailEnrolledInCourse(form.email, courseId)) {
    throw new ConflictError("You are already enrolled in this course. Please sign in to the LMS.");
  }
  if (await courseRegistrationRepository.findPaidRegistration(courseId, form.email)) {
    throw new ConflictError("A paid registration for this course already exists for this email.");
  }

  // Coming back to the form reuses the unpaid registration rather than adding another
  let existing = null;
  if (typeof body.reference === "string" && REFERENCE_PATTERN.test(body.reference)) {
    const candidate = await courseRegistrationRepository.findByReference(body.reference);
    if (candidate && candidate.status !== "PAID" && candidate.courseId === courseId && !candidate.bundleGroup) existing = candidate;
  }
  if (!existing) existing = await courseRegistrationRepository.findOpenRegistration(courseId, form.email);

  const fields = {
    ...form,
    ...option,
    ...price,
    scheduleLabel,
    currencyCode: course.currencyCode.toUpperCase(),
    ...(websiteUserId ? { websiteUserId: String(websiteUserId).slice(0, 100) } : {}),
  };
  const reg = existing
    ? await courseRegistrationRepository.update(existing.registrationId, { ...fields, status: "PENDING" })
    : await courseRegistrationRepository.create({ ...fields, courseId });

  if (body.sendPaymentEmail !== false) {
    deliverInBackground("bank transfer instructions", () => bankTransferEmails.sendPaymentInstructions({
      to: reg.email,
      fullName: [reg.firstName, reg.lastName].filter(Boolean).join(" "),
      itemLabel: courseLabel(reg),
      kindLabel: "Course",
      amount: Number(reg.firstPaymentAmount ?? reg.amount),
      extraRows: [
        ...(reg.scheduleLabel ? [["Schedule", reg.scheduleLabel]] : []),
        ...(reg.paymentType && reg.paymentType !== "FULL_PAYMENT"
          ? [["Payment plan", `${PLAN_NAMES[reg.paymentType]} (total ${reg.currencyCode} ${Number(reg.amount).toLocaleString("en-US")})`]]
          : []),
      ],
      currencyCode: reg.currencyCode,
      reference: reg.reference,
      uploadUrl: payLink(reg),
    }));
  }

  return formatRegistration(reg);
}

async function getRegistration(reference) {
  const reg = await findOrThrow(reference);
  const group = await bundleGroupOf(reg);
  return group ? formatBundleRegistration(group) : formatRegistration(reg);
}

/** Provision the LMS side of a paid registration (account, enrollment, payment); sends no email */
async function provisionPaid(registrationId, { paymentMethod = "BANK_TRANSFER", transactionRef = null } = {}) {
  // Prepared before the transaction: only used when no LMS account exists yet
  const password = `Citech@${crypto.randomBytes(3).toString("hex")}${Date.now().toString().slice(-3)}!`;
  const newAccount = {
    password,
    passwordHash: await bcrypt.hash(password, BCRYPT_SALT_ROUNDS),
    studentCode: await studentService.generateStudentCode(),
  };

  return courseRegistrationRepository.completePaid(registrationId, {
    newAccount,
    lockOfferPrice: coursePriceService.lockOfferPrice,
    paymentMethod,
    transactionRef,
  });
}

/** Provision the LMS side of a paid registration and send the emails (once) */
async function completePaidRegistration(registrationId, options = {}) {
  const { registration, newlyPaid, account, batchName, whatsappUrl } = await provisionPaid(registrationId, options);
  if (!newlyPaid) return registration;

  const fullName = [registration.firstName, registration.lastName].filter(Boolean).join(" ");
  const label = courseLabel(registration);
  const loginUrl = `${FRONTEND_URL.replace(/\/$/, "")}/login`;

  if (account?.created) {
    deliverInBackground("welcome", () => emailService.sendStudentWelcomeEmail({
      to: registration.email,
      fullName,
      studentCode: account.studentCode,
      initialPassword: account.password,
      courseName: registration.course?.courseName,
      batchName: batchName || undefined,
      whatsappUrl: whatsappUrl || undefined,
    }));
  } else if (account) {
    deliverInBackground("confirmation", () => emailService.sendCourseRegistrationConfirmation({
      to: registration.email,
      fullName,
      courseLabel: label,
      batchName,
      amount: Number(registration.amount),
      currencyCode: registration.currencyCode,
      reference: registration.reference,
      loginUrl,
      whatsappUrl: whatsappUrl || undefined,
    }));
  }

  if (registration.needsAttention) {
    console.warn(`[course-registration] ${registration.registrationId} needs attention: ${registration.needsAttention}`);
  }
  if (REGISTRATION_NOTIFY_EMAIL) {
    deliverInBackground("admin notice", () => emailService.sendCourseRegistrationAdminNotice({
      to: REGISTRATION_NOTIFY_EMAIL,
      candidate: `${fullName} <${registration.email}>`,
      courseLabel: label,
      amount: Number(registration.amount),
      currencyCode: registration.currencyCode,
      reference: registration.reference,
      studentCode: account?.studentCode ?? null,
      batchName,
      needsAttention: registration.needsAttention,
    }));
  }
  return registration;
}

// ── Bundles ─────────────────────────────────────────────────────────────────
//
// A bundle purchase is one registration per course, sharing bundleGroup. The first of them
// (lowest id) is the lead: the candidate's page, the bank slip and the emails go through it.

/** Every registration of one bundle purchase, the lead first; null for a single-course registration */
async function bundleGroupOf(reg) {
  if (!reg?.bundleGroup) return null;
  return courseRegistrationRepository.findBundleGroup(reg.bundleGroup);
}

/** "Bundle title (Course A + Course B)" */
function bundleLabel(group) {
  const title = group[0]?.bundle?.title || "Course bundle";
  return `${title} (${group.map((r) => r.course?.courseName ?? "Course").join(" + ")})`;
}

/** What the whole bundle costs and what is due now */
function bundleTotals(group) {
  const sum = (pick) => Math.round(group.reduce((total, r) => total + Number(pick(r) ?? 0), 0) * 100) / 100;
  return {
    amount: sum((r) => r.amount),
    amountDueNow: sum((r) => r.firstPaymentAmount ?? r.amount),
    listTotal: sum((r) => r.listPrice ?? r.amount),
  };
}

/** One page for the whole bundle: the lead's details with the bundle's totals and courses */
function formatBundleRegistration(group) {
  const lead = group[0];
  const base = formatRegistration(lead);
  const totals = bundleTotals(group);
  const paymentType = lead.paymentType || "FULL_PAYMENT";

  // Every course's parts fall due on the same days (30 days apart), so they add up by number
  const merged = new Map();
  for (const r of group) {
    for (const part of splitFee({ paymentType, total: Number(r.amount), durationWeeks: r.course?.durationWeeks })) {
      const row = merged.get(part.installmentNo) || { installmentNo: part.installmentNo, amount: 0, dueAfterDays: part.dueAfterDays };
      row.amount = Math.round((row.amount + part.amount) * 100) / 100;
      merged.set(part.installmentNo, row);
    }
  }

  return {
    ...base,
    status: group.every((r) => r.status === "PAID") ? "PAID" : lead.status === "FAILED" ? "FAILED" : "PENDING",
    courseName: lead.bundle?.title ?? "Course bundle",
    courseLabel: bundleLabel(group),
    amount: totals.amount,
    amountDueNow: totals.amountDueNow,
    installments: [...merged.values()].sort((a, b) => a.installmentNo - b.installmentNo),
    bundle: {
      bundleId: lead.bundleId,
      title: lead.bundle?.title ?? "Course bundle",
      listTotal: totals.listTotal,
      discount: Math.round((totals.listTotal - totals.amount) * 100) / 100,
      courses: group.map((r) => ({
        courseId: r.courseId,
        courseName: r.course?.courseName ?? "Course",
        listPrice: Number(r.listPrice ?? r.amount),
        amount: Number(r.amount),
        amountDueNow: Number(r.firstPaymentAmount ?? r.amount),
      })),
    },
  };
}

/**
 * The slip of a bundle was approved: enrol the student in every course of the bundle, then
 * send one email for the lot. Safe to run again: courses already done are skipped.
 */
async function completePaidBundle(leadRegistrationId, { paymentMethod = "BANK_TRANSFER", slipId = null } = {}) {
  const lead = await courseRegistrationRepository.findById(leadRegistrationId);
  const group = (await bundleGroupOf(lead)) || [lead];

  const results = [];
  for (const reg of group) {
    results.push(
      await provisionPaid(reg.registrationId, {
        paymentMethod,
        transactionRef: slipId ? `SLIP-R${slipId}-C${reg.courseId}` : `WEB-${reg.reference}`,
      })
    );
  }
  if (!results.some((r) => r.newlyPaid)) return formatBundleRegistration(await bundleGroupOf(lead) || [lead]);

  const done = (await bundleGroupOf(lead)) || [lead];
  const fullName = [lead.firstName, lead.lastName].filter(Boolean).join(" ");
  const label = bundleLabel(done);
  const totals = bundleTotals(done);
  const created = results.find((r) => r.account?.created)?.account || null;
  const studentCode = results.find((r) => r.account)?.account?.studentCode ?? null;
  const batches = results.map((r) => r.batchName).filter(Boolean).join(", ") || null;
  const whatsappUrl = results.find((r) => r.whatsappUrl)?.whatsappUrl || undefined;
  const needsAttention = done.map((r) => r.needsAttention && `${r.course?.courseName}: ${r.needsAttention}`).filter(Boolean).join(" ") || null;

  if (created) {
    deliverInBackground("welcome", () => emailService.sendStudentWelcomeEmail({
      to: lead.email,
      fullName,
      studentCode: created.studentCode,
      initialPassword: created.password,
      courseName: label,
      batchName: batches || undefined,
      whatsappUrl,
    }));
  } else if (studentCode) {
    deliverInBackground("confirmation", () => emailService.sendCourseRegistrationConfirmation({
      to: lead.email,
      fullName,
      courseLabel: label,
      batchName: batches,
      amount: totals.amountDueNow,
      currencyCode: lead.currencyCode,
      reference: lead.reference,
      loginUrl: `${FRONTEND_URL.replace(/\/$/, "")}/login`,
      whatsappUrl,
    }));
  }
  if (needsAttention) console.warn(`[course-registration] bundle ${lead.bundleGroup} needs attention: ${needsAttention}`);
  if (REGISTRATION_NOTIFY_EMAIL) {
    deliverInBackground("admin notice", () => emailService.sendCourseRegistrationAdminNotice({
      to: REGISTRATION_NOTIFY_EMAIL,
      candidate: `${fullName} <${lead.email}>`,
      courseLabel: label,
      amount: totals.amountDueNow,
      currencyCode: lead.currencyCode,
      reference: lead.reference,
      studentCode,
      batchName: batches,
      needsAttention,
    }));
  }
  return formatBundleRegistration(done);
}

// ── Website (shared secret) ─────────────────────────────────────────────────

/** Courses a website login has paid for, so the website can unlock its content */
async function listPaidForWebsiteUser(websiteUserId) {
  const id = cleanText(websiteUserId, { label: "websiteUserId", required: true, max: 100 });
  const regs = await courseRegistrationRepository.listPaidForWebsiteUser(id);
  return regs.map(formatRegistration);
}

// ── Admin ───────────────────────────────────────────────────────────────────

async function listForAdmin(query = {}) {
  const status = query.status ? String(query.status).toUpperCase() : undefined;
  if (status && !["PENDING", "PAID", "FAILED"].includes(status)) {
    throw new BadRequestError("Status must be one of PENDING, PAID, FAILED");
  }
  const courseId = query.courseId ? parseCourseId(query.courseId) : undefined;
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 20));
  const { items, total } = await courseRegistrationRepository.listForAdmin({
    status,
    courseId,
    needsAttention: query.needsAttention === "true",
    search: query.search ? String(query.search).trim().slice(0, 100) : undefined,
    skip: (page - 1) * limit,
    take: limit,
  });
  return {
    items: items.map(formatAdminRegistration),
    pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

module.exports = {
  createRegistration,
  quoteForCourse,
  getRegistration,
  completePaidRegistration,
  completePaidBundle,
  bundleGroupOf,
  bundleLabel,
  bundleTotals,
  formatBundleRegistration,
  parseForm,
  parseOption,
  deliverInBackground,
  findOrThrow,
  courseLabel,
  payLink,
  listPaidForWebsiteUser,
  listForAdmin,
  // exported for tests
  formatRegistration,
};
