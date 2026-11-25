const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const courseRegistrationRepository = require("../repositories/courseRegistration.repository");
const coursePriceService = require("./coursePrice.service");
const studentService = require("./student.service");
const mpgsService = require("./mpgs.service");
const emailService = require("./email.service");
const { parseReturnUrl } = require("../utils/paymentReturn");
const { MPGS, FRONTEND_URL, WEBSITE_URL, REGISTRATION_NOTIFY_EMAIL } = require("../config/env");
const { BadRequestError, NotFoundError, ConflictError } = require("../utils/errors");

/**
 * Course registrations from the public website, handled entirely here so the
 * website never touches the LMS database.
 *
 *   1. createRegistration - the website's registration form; PENDING, priced from
 *                           the course (offer price while one runs). A "pay now"
 *                           link is emailed so the candidate can pay later.
 *   2. startCheckout      - re-prices (an offer may have ended), then starts a
 *                           Commercial Bank (MPGS) hosted checkout.
 *   3. verifyRegistration - asks the gateway for the order; once paid the LMS
 *                           account is created or linked, the student enrolled,
 *                           the payment recorded and the emails sent.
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
async function quote(course, option) {
  if (!course || course.status !== "ACTIVE") {
    throw new NotFoundError("This course is no longer open for registration");
  }
  if (course.isFree) throw new BadRequestError("This is a free course and needs no registration here");
  if ((course.currencyCode || "").toUpperCase() !== MPGS.CURRENCY) {
    throw new BadRequestError("Online payment isn't available for this course. Please contact us to enroll.");
  }
  const offered = course.deliveryOptions.some((o) => o.format === option.format && o.mode === option.mode);
  if (!offered) {
    throw new BadRequestError("Please select a study option this course offers");
  }

  const result = await coursePriceService.quoteForEnrollment({
    courseId: course.courseId,
    team: `${option.format}_${option.mode}`,
  });
  if (!(result.price > 0)) {
    throw new BadRequestError("This study option has no price set. Please contact us to enroll.");
  }
  return {
    amount: Math.round(result.price * 100) / 100,
    listPrice: result.fields.listPrice ?? null,
    offerPrice: result.fields.offerPrice ?? null,
    courseOfferId: result.fields.courseOfferId ?? null,
  };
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
    firstName: reg.firstName,
    lastName: reg.lastName,
    email: reg.email,
    phone: reg.phone,
    amount: Number(reg.amount),
    currencyCode: reg.currencyCode,
    orderId: reg.orderId,
    paidAt: reg.paidAt,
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
  const price = await quote(course, option);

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
    if (candidate && candidate.status !== "PAID" && candidate.courseId === courseId) existing = candidate;
  }
  if (!existing) existing = await courseRegistrationRepository.findOpenRegistration(courseId, form.email);

  const fields = {
    ...form,
    ...option,
    ...price,
    currencyCode: course.currencyCode.toUpperCase(),
    ...(websiteUserId ? { websiteUserId: String(websiteUserId).slice(0, 100) } : {}),
  };
  const reg = existing
    ? await courseRegistrationRepository.update(existing.registrationId, { ...fields, status: "PENDING" })
    : await courseRegistrationRepository.create({ ...fields, courseId });

  if (body.sendPaymentEmail !== false) {
    deliverInBackground("payment request", () => emailService.sendCourseRegistrationPaymentRequest({
      to: reg.email,
      fullName: [reg.firstName, reg.lastName].filter(Boolean).join(" "),
      courseLabel: courseLabel(reg),
      amount: Number(reg.amount),
      currencyCode: reg.currencyCode,
      reference: reg.reference,
      payUrl: payLink(reg),
    }));
  }

  return formatRegistration(reg);
}

async function getRegistration(reference) {
  return formatRegistration(await findOrThrow(reference));
}

/**
 * Start (or restart) payment. When the price changed since registering (an
 * offer ended or started) the new amount is saved and returned instead, so the
 * candidate can review it first.
 * @returns {Promise<{priceChanged: true, previousAmount: number, registration: object}
 *   | {sessionId: string, checkoutScriptUrl: string, registration: object}>}
 */
async function startCheckout(reference, body = {}) {
  let reg = await findOrThrow(reference);
  const returnUrl = parseReturnUrl(body.returnUrl, { regId: reg.reference });

  // An earlier attempt may have been paid without the candidate coming back
  if (reg.status !== "PAID" && reg.orderId) reg = await settleWithGateway(reg);
  if (reg.status === "PAID") throw new ConflictError("This registration is already paid");

  const price = await quote(reg.course, { format: reg.format, mode: reg.mode });
  if (Math.abs(price.amount - Number(reg.amount)) >= 0.005) {
    const previousAmount = Number(reg.amount);
    reg = await courseRegistrationRepository.update(reg.registrationId, price);
    return { priceChanged: true, previousAmount, registration: formatRegistration(reg) };
  }

  const orderId = `CR${reg.registrationId}T${Date.now().toString().slice(-10)}`;
  const { sessionId } = await mpgsService.createCheckoutSession({
    orderId,
    amount: Number(reg.amount),
    currency: reg.currencyCode,
    description: courseLabel(reg),
    reference: `COURSE-${reg.registrationId}`,
    returnUrl: returnUrl.toString(),
    merchantSiteUrl: returnUrl.origin,
    customer: { email: reg.email, firstName: reg.firstName, lastName: reg.lastName, phone: reg.phone },
  });

  reg = await courseRegistrationRepository.update(reg.registrationId, {
    orderId,
    checkoutAt: new Date(),
    status: "PENDING",
  });
  return { sessionId, checkoutScriptUrl: mpgsService.checkoutScriptUrl(), registration: formatRegistration(reg) };
}

/**
 * Called when the candidate comes back from the payment page.
 * @returns {Promise<{registration: object, isPaid: boolean, alreadyExists: boolean}>}
 */
async function verifyRegistration(reference) {
  let reg = await findOrThrow(reference);
  if (reg.status !== "PAID" && reg.orderId) reg = await settleWithGateway(reg);
  const isPaid = reg.status === "PAID";
  return {
    registration: formatRegistration(reg),
    isPaid,
    // Paid into an LMS account that existed before: no new credentials were sent
    alreadyExists: isPaid && !reg.newAccount && reg.studentId !== null,
  };
}

async function settleWithGateway(reg) {
  const order = await mpgsService.getOrder(reg.orderId);

  if (order.isPaid) {
    const amountMatches =
      order.amount === null ||
      (Math.abs(order.amount - Number(reg.amount)) < 0.005 && (!order.currency || order.currency === reg.currencyCode));
    if (!amountMatches) {
      console.error(
        `[course-registration] ${reg.registrationId}: gateway amount ${order.amount} ${order.currency} does not match ${reg.amount} ${reg.currencyCode}`
      );
      return reg;
    }
    return completePaidRegistration(reg.registrationId);
  }

  if (order.isFailed && reg.status !== "FAILED") {
    return courseRegistrationRepository.update(reg.registrationId, { status: "FAILED" });
  }
  return reg;
}

/** Provision the LMS side of a paid registration and send the emails (once) */
async function completePaidRegistration(registrationId) {
  // Prepared before the transaction: only used when no LMS account exists yet
  const password = `Citech@${crypto.randomBytes(3).toString("hex")}${Date.now().toString().slice(-3)}!`;
  const newAccount = {
    password,
    passwordHash: await bcrypt.hash(password, BCRYPT_SALT_ROUNDS),
    studentCode: await studentService.generateStudentCode(),
  };

  const { registration, newlyPaid, account, batchName, whatsappUrl } = await courseRegistrationRepository.completePaid(
    registrationId,
    { newAccount, lockOfferPrice: coursePriceService.lockOfferPrice }
  );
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
  getRegistration,
  startCheckout,
  verifyRegistration,
  listPaidForWebsiteUser,
  listForAdmin,
  // exported for tests
  formatRegistration,
};
