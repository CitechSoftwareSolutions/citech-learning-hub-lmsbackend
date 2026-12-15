const crypto = require("crypto");
const prisma = require("../config/db");
const pricing = require("../utils/bundlePricing");
const courseRegistrationService = require("./courseRegistration.service");
const courseRegistrationRepository = require("../repositories/courseRegistration.repository");
const bankTransferEmails = require("./bankTransferEmails.service");
const batchSchedule = require("./batchSchedule.service");
const { PLAN_NAMES, PAYMENT_TYPES, splitFee } = require("../utils/registrationInstallments");
const { BadRequestError, NotFoundError, ConflictError } = require("../utils/errors");

/**
 * Bundle offers: two or more courses bought together for less.
 *
 * Admin   - create a bundle by choosing its courses, then a discount for paying in full and/or
 *           a discount for paying in installments, each with its own start and end. A bundle
 *           can be edited at any time (students who already registered keep the price they
 *           got), ended early, or deleted while nobody has registered for it. Its courses are
 *           fixed once someone has registered.
 *           Courses can be put in a "choose one" group (e.g. Programming: C or Python): the
 *           student takes exactly one course of each group, plus every course outside a group.
 * Website - running bundles are listed; registering creates one course registration per
 *           course (sharing a bundleGroup), priced at the course's share of the discount. One
 *           bank slip pays for the lot, and approving it enrols the student in every course.
 */

const MAX_COURSES = 10;
const MAX_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;
const MONEY = /^\d+(\.\d{1,2})?$/;
const FORMAT_LABELS = { ONLINE: "Online", PHYSICAL: "Physical" };
const MODE_LABELS = { GROUP: "Group", INDIVIDUAL: "Individual" };

const COURSE_SELECT = {
  courseId: true,
  courseName: true,
  status: true,
  isFree: true,
  currencyCode: true,
  durationWeeks: true,
  coverImageKey: true,
  deliveryOptions: { where: { isActive: true }, select: { format: true, mode: true, price: true } },
  paymentOptions: { where: { isEnabled: true }, select: { paymentType: true } },
};

const INCLUDE = {
  courses: { include: { course: { select: COURSE_SELECT } } },
  _count: { select: { registrations: true } },
};

const optionLabel = (key) => {
  const [format, mode] = key.split("_");
  return `${FORMAT_LABELS[format] ?? format} · ${MODE_LABELS[mode] ?? mode}`;
};

const byName = (a, b) => a.courseName.localeCompare(b.courseName) || a.courseId - b.courseId;

/** Every course of the bundle, alternatives included, in a stable order (by name) */
const coursesOf = (bundle) => bundle.courses.map((bc) => bc.course).sort(byName);

/**
 * The bundle's slots: courses every student takes, and "choose one" groups.
 * @returns {{ fixed: object[], groups: Array<{ label: string, courses: object[] }> }}
 */
function slotsOf(bundle) {
  const fixed = [];
  const groups = new Map();
  for (const bc of bundle.courses) {
    const label = bc.choiceGroup ? bc.choiceGroup.trim() : "";
    if (!label) {
      fixed.push(bc.course);
      continue;
    }
    const key = batchSchedule.keyOf(label);
    if (!groups.has(key)) groups.set(key, { label, courses: [] });
    groups.get(key).courses.push(bc.course);
  }
  const list = [...groups.values()]
    .map((g) => ({ ...g, courses: g.courses.sort(byName) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return { fixed: fixed.sort(byName), groups: list };
}

/** The courses a student takes for one pick per group; also decides who takes the rounding */
const selectionOf = (slots, picks) => [...slots.fixed, ...picks].sort(byName);

/** What the bundle shows by default: the first course of each group */
const defaultSelection = (bundle) => {
  const slots = slotsOf(bundle);
  return selectionOf(slots, slots.groups.map((g) => g.courses[0]));
};

/** Every combination a student could choose */
function allSelections(slots) {
  let combos = [[]];
  for (const g of slots.groups) combos = combos.flatMap((picked) => g.courses.map((c) => [...picked, c]));
  return combos.map((picks) => selectionOf(slots, picks));
}

// ── Parsing ─────────────────────────────────────────────────────────────────

function parseId(value, label = "bundle id") {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestError(`Invalid ${label}`);
  return id;
}

function parseText(value, { label, required = false, max }) {
  const text = value === undefined || value === null ? "" : String(value).trim();
  if (required && !text) throw new BadRequestError(`${label} is required`);
  if (text.length > max) throw new BadRequestError(`${label} must be at most ${max} characters`);
  return text || null;
}

function parseDate(value, label) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value.trim())) {
    throw new BadRequestError(`${label} must be a date and time`);
  }
  const date = new Date(value.trim());
  if (Number.isNaN(date.getTime())) throw new BadRequestError(`${label} is not a valid date`);
  return date;
}

/** One discount ({ discountType, discountValue, startsAt, endsAt }), or null to leave it out */
function parseDiscount(input, name) {
  if (input === undefined || input === null || input === false) return null;
  if (typeof input !== "object") throw new BadRequestError(`The ${name} discount is not valid`);
  const type = String(input.discountType || "").toUpperCase();
  if (!["AMOUNT", "PERCENT"].includes(type)) throw new BadRequestError(`Choose an amount or a percentage for the ${name} discount`);
  const text = typeof input.discountValue === "number" ? String(input.discountValue) : String(input.discountValue ?? "").trim();
  if (!MONEY.test(text) || !(Number(text) > 0)) {
    throw new BadRequestError(`The ${name} discount must be a positive number with at most 2 decimals`);
  }
  const value = Number(text);
  if (type === "PERCENT" && value >= 100) throw new BadRequestError(`The ${name} discount must be less than 100%`);
  const startsAt = parseDate(input.startsAt, `The ${name} discount start`);
  const endsAt = parseDate(input.endsAt, `The ${name} discount end`);
  if (endsAt <= startsAt) throw new BadRequestError(`The ${name} discount must end after it starts`);
  if (endsAt - startsAt > MAX_DAYS * DAY_MS) throw new BadRequestError(`The ${name} discount can run for at most ${MAX_DAYS} days`);
  return { type, value, startsAt, endsAt };
}

/** Courses, title and discounts from the admin form, checked against the courses themselves */
async function parseBundle(body = {}) {
  const title = parseText(body.title, { label: "Title", required: true, max: 120 });
  const description = parseText(body.description, { label: "Description", max: 500 });

  if (!Array.isArray(body.courseIds)) throw new BadRequestError("Choose the courses in the bundle");
  const courseIds = [...new Set(body.courseIds.map((id) => parseId(id, "course id")))];
  if (courseIds.length < 2) throw new BadRequestError("A bundle needs at least 2 courses");
  if (courseIds.length > MAX_COURSES) throw new BadRequestError(`A bundle can have at most ${MAX_COURSES} courses`);

  const courses = await prisma.course.findMany({ where: { courseId: { in: courseIds } }, select: COURSE_SELECT });
  if (courses.length !== courseIds.length) throw new NotFoundError("One or more courses were not found");
  for (const c of courses) {
    if (c.isFree) throw new BadRequestError(`${c.courseName} is a free course and cannot be in a bundle`);
    if (c.status !== "ACTIVE") throw new BadRequestError(`${c.courseName} is not active`);
  }
  if (new Set(courses.map((c) => c.currencyCode.toUpperCase())).size > 1) {
    throw new BadRequestError("All courses in a bundle must use the same currency");
  }
  // "Choose one" groups: { [courseId]: "Programming" }
  const rawGroups = body.choiceGroups && typeof body.choiceGroups === "object" ? body.choiceGroups : {};
  const links = courseIds.map((courseId) => {
    const raw = rawGroups[courseId] ?? rawGroups[String(courseId)];
    const label = raw === undefined || raw === null ? "" : String(raw).replace(/\s+/g, " ").trim();
    if (label.length > 60) throw new BadRequestError("A choice group name must be at most 60 characters");
    return { courseId, choiceGroup: label || null };
  });
  const slots = slotsOf({ courses: links.map((l) => ({ ...l, course: courses.find((c) => c.courseId === l.courseId) })) });
  for (const g of slots.groups) {
    if (g.courses.length < 2) {
      throw new BadRequestError(`The choice "${g.label}" has only one course. Add another course to it, or clear its name.`);
    }
  }
  if (slots.fixed.length + slots.groups.length < 2) {
    throw new BadRequestError("A student must get at least 2 courses from the bundle. Add a course outside the choice groups.");
  }
  const selections = allSelections(slots);
  // One spelling per group (the first one typed)
  for (const l of links) {
    if (l.choiceGroup) l.choiceGroup = slots.groups.find((g) => batchSchedule.keyOf(g.label) === batchSchedule.keyOf(l.choiceGroup)).label;
  }

  const options = pricing.commonOptions(courses);
  if (options.length === 0) {
    throw new BadRequestError(
      "These courses have no study option in common (e.g. all Online · Group). Students pick one option for the whole bundle."
    );
  }

  const full = parseDiscount(body.full, "full payment");
  const installment = parseDiscount(body.installment, "installment");
  if (!full && !installment) throw new BadRequestError("Set a discount for paying in full, for installments, or both");
  if (installment && pricing.commonPlans(courses).length === 0) {
    throw new BadRequestError("Not every course in the bundle allows installment payments, so the installment discount cannot be used");
  }

  // The discount must leave something to pay for every study option and every choice
  for (const [name, discount] of [["full payment", full], ["installment", installment]]) {
    if (!discount) continue;
    for (const key of options) {
      const [format, mode] = key.split("_");
      for (const selection of selections) {
        const price = pricing.priceWith(discount, selection, format, mode);
        if (!price || !(price.total > 0)) {
          throw new BadRequestError(`The ${name} discount is more than the ${optionLabel(key)} total (${price?.listTotal ?? 0})`);
        }
      }
    }
  }

  const sideFields = (prefix, d) => ({
    [`${prefix}DiscountType`]: d ? d.type : null,
    [`${prefix}DiscountValue`]: d ? d.value : null,
    [`${prefix}StartsAt`]: d ? d.startsAt : null,
    [`${prefix}EndsAt`]: d ? d.endsAt : null,
  });

  return {
    courseIds,
    links,
    data: { title, description, ...sideFields("full", full), ...sideFields("installment", installment) },
  };
}

// ── Formatting ──────────────────────────────────────────────────────────────

function sideDto(bundle, side, at) {
  const d = pricing.discountOf(bundle, side);
  if (!d) return null;
  return {
    discountType: d.type,
    discountValue: d.value,
    startsAt: d.startsAt,
    endsAt: d.endsAt,
    effectiveEnd: pricing.effectiveEnd(bundle, side),
    status: pricing.sideStatus(bundle, side, at),
  };
}

/** The price of each study option, with each discount */
function optionPrices(bundle, courses) {
  return pricing.commonOptions(courses).map((key) => {
    const [format, mode] = key.split("_");
    const full = pricing.discountOf(bundle, "full");
    const installment = pricing.discountOf(bundle, "installment");
    const base = pricing.priceWith(null, courses, format, mode);
    const withFull = full ? pricing.priceWith(full, courses, format, mode) : null;
    const withInstallment = installment ? pricing.priceWith(installment, courses, format, mode) : null;
    return {
      feeKey: key,
      label: optionLabel(key),
      listTotal: base?.listTotal ?? null,
      fullTotal: withFull?.total ?? null,
      installmentTotal: withInstallment?.total ?? null,
      courses: (withFull || withInstallment || base)?.courses.map((c) => ({ courseId: c.courseId, listPrice: c.listPrice })) ?? [],
    };
  });
}

/** Each course's choice group, by course id */
const groupOf = (bundle) => new Map(bundle.courses.map((bc) => [bc.courseId, bc.choiceGroup || null]));

function formatAdmin(bundle, at = new Date()) {
  const courses = coursesOf(bundle);
  const groups = groupOf(bundle);
  const shown = defaultSelection(bundle);
  return {
    bundleId: bundle.bundleId,
    title: bundle.title,
    description: bundle.description,
    status: pricing.bundleStatus(bundle, at),
    cancelledAt: bundle.cancelledAt,
    currencyCode: courses[0]?.currencyCode?.toUpperCase() ?? "LKR",
    courses: courses.map((c) => ({ courseId: c.courseId, courseName: c.courseName, status: c.status, choiceGroup: groups.get(c.courseId) })),
    full: sideDto(bundle, "full", at),
    installment: sideDto(bundle, "installment", at),
    plans: pricing.commonPlans(courses),
    /** Prices of the default choice (the first course of each choice group) */
    options: optionPrices(bundle, shown),
    hasChoices: slotsOf(bundle).groups.length > 0,
    registrationCount: bundle._count?.registrations ?? 0,
    createdAt: bundle.createdAt,
    updatedAt: bundle.updatedAt,
  };
}

/**
 * What a website visitor may see: only the discounts running now.
 * Totals are for the default choice; each course carries its own prices and schedules so the
 * website can price the courses the student picks (the server checks it again on registering).
 */
function formatPublic(bundle, at = new Date(), schedules = new Map()) {
  const courses = coursesOf(bundle);
  const groups = groupOf(bundle);
  const slots = slotsOf(bundle);
  const running = (side) => pricing.isSideRunning(bundle, side, at);
  const options = optionPrices(bundle, defaultSelection(bundle)).map((o) => ({
    feeKey: o.feeKey,
    label: o.label,
    listTotal: o.listTotal,
    fullTotal: running("full") ? o.fullTotal : null,
    installmentTotal: running("installment") ? o.installmentTotal : null,
  }));
  const side = (name) => {
    if (!running(name)) return null;
    const d = pricing.discountOf(bundle, name);
    return { discountType: d.type, discountValue: d.value, endsAt: pricing.effectiveEnd(bundle, name) };
  };
  return {
    bundleId: bundle.bundleId,
    title: bundle.title,
    description: bundle.description,
    currencyCode: courses[0]?.currencyCode?.toUpperCase() ?? "LKR",
    courses: courses.map((c) => ({
      courseId: c.courseId,
      courseName: c.courseName,
      durationWeeks: c.durationWeeks,
      coverImageKey: c.coverImageKey,
      choiceGroup: groups.get(c.courseId),
      /** The course's own fee for each study option */
      prices: Object.fromEntries(
        pricing.commonOptions(courses).map((key) => {
          const [format, mode] = key.split("_");
          return [key, pricing.coursePrice(c, format, mode)];
        })
      ),
      /** Schedules its open batches offer (Group places) */
      schedules: (schedules.get(c.courseId) || []).map((s) => ({ label: s.label, details: s.details, startDate: s.startDate })),
    })),
    /** "Choose one" groups, e.g. { label: "Programming", courseIds: [3, 7] } */
    choices: slots.groups.map((g) => ({ label: g.label, courseIds: g.courses.map((c) => c.courseId) })),
    options,
    full: side("full"),
    installment: side("installment") ? { ...side("installment"), plans: pricing.commonPlans(courses) } : null,
  };
}

async function load(bundleId) {
  const bundle = await prisma.courseBundle.findUnique({ where: { bundleId: parseId(bundleId) }, include: INCLUDE });
  if (!bundle) throw new NotFoundError("Bundle not found");
  return bundle;
}

// ── Admin ───────────────────────────────────────────────────────────────────

async function listForAdmin() {
  const bundles = await prisma.courseBundle.findMany({ include: INCLUDE, orderBy: { createdAt: "desc" } });
  return bundles.map((b) => formatAdmin(b));
}

async function getForAdmin(bundleId) {
  return formatAdmin(await load(bundleId));
}

async function create(body, adminUserId) {
  const { links, data } = await parseBundle(body);
  const bundle = await prisma.courseBundle.create({
    data: {
      ...data,
      createdBy: adminUserId ?? null,
      courses: { create: links },
    },
    include: INCLUDE,
  });
  return formatAdmin(bundle);
}

/** Change anything. Registered students keep their price; the courses are fixed once anyone has registered */
async function update(bundleId, body) {
  const current = await load(bundleId);
  const { links, data } = await parseBundle(body);
  const signature = (list) =>
    list
      .map((l) => `${l.courseId}:${batchSchedule.keyOf(l.choiceGroup)}`)
      .sort()
      .join(",");
  const coursesChanged = signature(current.courses) !== signature(links);
  if (coursesChanged && current._count.registrations > 0) {
    throw new ConflictError("Students have already registered for this bundle, so its courses and choices can no longer change");
  }
  await prisma.$transaction([
    prisma.courseBundle.update({ where: { bundleId: current.bundleId }, data: { ...data, cancelledAt: null } }),
    ...(coursesChanged
      ? [
          prisma.courseBundleCourse.deleteMany({ where: { bundleId: current.bundleId } }),
          prisma.courseBundleCourse.createMany({ data: links.map((l) => ({ ...l, bundleId: current.bundleId })) }),
        ]
      : []),
  ]);
  return formatAdmin(await load(current.bundleId));
}

/** Stop both discounts now; students who already registered keep their price */
async function end(bundleId) {
  const bundle = await load(bundleId);
  if (pricing.bundleStatus(bundle) === "ENDED") throw new ConflictError("This bundle has already ended");
  await prisma.courseBundle.update({ where: { bundleId: bundle.bundleId }, data: { cancelledAt: new Date() } });
  return formatAdmin(await load(bundle.bundleId));
}

async function remove(bundleId) {
  const bundle = await load(bundleId);
  if (bundle._count.registrations > 0) {
    throw new ConflictError("Students have registered for this bundle, so it cannot be deleted. End it instead.");
  }
  await prisma.courseBundle.delete({ where: { bundleId: bundle.bundleId } });
  return { bundleId: bundle.bundleId };
}

// ── Website ─────────────────────────────────────────────────────────────────

async function listPublic(at = new Date()) {
  const bundles = await prisma.courseBundle.findMany({
    where: {
      cancelledAt: null,
      OR: [
        { fullStartsAt: { lte: at }, fullEndsAt: { gt: at } },
        { installmentStartsAt: { lte: at }, installmentEndsAt: { gt: at } },
      ],
    },
    include: INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  // Every course must still be open for registration
  const open = bundles
    .filter((b) => b.courses.every((bc) => bc.course.status === "ACTIVE" && !bc.course.isFree))
    .filter((b) => pricing.commonOptions(coursesOf(b)).length > 0);
  const schedules = await batchSchedule.schedulesFor(open.flatMap((b) => b.courses.map((bc) => bc.courseId)), { now: at });
  return open.map((b) => formatPublic(b, at, schedules));
}

async function getPublic(bundleId, at = new Date()) {
  const bundle = await load(bundleId);
  const open = bundle.courses.every((bc) => bc.course.status === "ACTIVE" && !bc.course.isFree);
  if (pricing.bundleStatus(bundle, at) !== "RUNNING" || !open) {
    throw new NotFoundError("This bundle offer is no longer available");
  }
  const schedules = await batchSchedule.schedulesFor(bundle.courses.map((bc) => bc.courseId), { now: at });
  return formatPublic(bundle, at, schedules);
}

/**
 * The website's bundle registration form: one unpaid registration per course, priced at the
 * course's share of the running discount. The candidate then pays by bank transfer and sends
 * one slip for the whole bundle.
 */
/** The courses the student picked: one per choice group (body.choices = course ids) */
function pickCourses(bundle, choices) {
  const slots = slotsOf(bundle);
  const picked = Array.isArray(choices) ? choices.map(Number).filter((id) => Number.isInteger(id) && id > 0) : [];
  const picks = slots.groups.map((g) => {
    const chosen = g.courses.filter((c) => picked.includes(c.courseId));
    if (chosen.length !== 1) {
      throw new BadRequestError(`Please choose one course for ${g.label}: ${g.courses.map((c) => c.courseName).join(" or ")}`);
    }
    return chosen[0];
  });
  return selectionOf(slots, picks);
}

async function register(bundleId, body = {}, { websiteUserId = null } = {}) {
  const bundle = await load(bundleId);
  if (!bundle.courses.every((bc) => bc.course.status === "ACTIVE" && !bc.course.isFree)) {
    throw new NotFoundError("This bundle offer is no longer available");
  }
  const courses = pickCourses(bundle, body.choices);

  const option = courseRegistrationService.parseOption(body);
  if (!option) throw new BadRequestError("Please choose a study option");
  const paymentType = body.paymentType ? String(body.paymentType).toUpperCase() : "FULL_PAYMENT";
  if (!PAYMENT_TYPES.includes(paymentType)) throw new BadRequestError("Choose how you will pay: full fee, 2 installments or monthly");
  if (paymentType !== "FULL_PAYMENT" && !pricing.commonPlans(courses).includes(paymentType)) {
    throw new BadRequestError("This bundle does not offer that payment plan");
  }
  const form = courseRegistrationService.parseForm(body);

  // Group places: one schedule for every course, from those all of the picked courses offer
  const scheduleLabel =
    option.mode === "GROUP"
      ? batchSchedule.pickSchedule(body.scheduleLabel, await batchSchedule.commonSchedules(courses.map((c) => c.courseId)))
      : null;

  const quote = pricing.quoteBundle({ bundle, courses, format: option.format, mode: option.mode, paymentType });
  if (!quote) {
    throw new BadRequestError(
      paymentType === "FULL_PAYMENT"
        ? "The bundle price for paying in full is not available right now"
        : "The bundle price for installments is not available right now"
    );
  }

  for (const c of courses) {
    if (await courseRegistrationRepository.isEmailEnrolledInCourse(form.email, c.courseId)) {
      throw new ConflictError(`You are already enrolled in ${c.courseName}, so this bundle is not available to you. Please contact us.`);
    }
    if (await courseRegistrationRepository.findPaidRegistration(c.courseId, form.email)) {
      throw new ConflictError(`A paid registration for ${c.courseName} already exists for this email.`);
    }
  }

  // Coming back to the form updates the same unpaid bundle purchase, unless its slip is being checked
  let existing = await courseRegistrationRepository.findOpenBundleGroup(bundle.bundleId, form.email);
  if (existing && existing[0]?.slips?.[0]?.status === "PENDING") {
    throw new ConflictError("Your slip for this bundle is already waiting for approval. You will get an email once it is checked.");
  }
  // A different choice of courses starts a new purchase; the old unpaid one is closed
  const sameCourses = (group) =>
    group.map((r) => r.courseId).sort((a, b) => a - b).join(",") === courses.map((c) => c.courseId).sort((a, b) => a - b).join(",");
  let abandoned = null;
  if (existing && !sameCourses(existing)) {
    abandoned = existing.map((r) => r.registrationId);
    existing = null;
  }

  const currencyCode = courses[0].currencyCode.toUpperCase();
  const fieldsFor = (course, line) => ({
    ...form,
    ...option,
    amount: line.price,
    currencyCode,
    listPrice: line.listPrice,
    offerPrice: line.price < line.listPrice ? line.price : null,
    courseOfferId: null,
    paymentType,
    firstPaymentAmount: splitFee({ paymentType, total: line.price, durationWeeks: course.durationWeeks })[0].amount,
    scheduleLabel,
    checkoutAt: null,
    status: "PENDING",
    bundleId: bundle.bundleId,
    ...(websiteUserId ? { websiteUserId: String(websiteUserId).slice(0, 100) } : {}),
  });

  const group = existing?.[0]?.bundleGroup || crypto.randomUUID();
  await prisma.$transaction(async (tx) => {
    if (abandoned) {
      await tx.courseRegistration.updateMany({ where: { registrationId: { in: abandoned }, status: "PENDING" }, data: { status: "FAILED" } });
    }
    for (const course of courses) {
      const line = quote.courses.find((l) => l.courseId === course.courseId);
      const fields = fieldsFor(course, line);
      const mine = existing?.find((r) => r.courseId === course.courseId);
      if (mine) await tx.courseRegistration.update({ where: { registrationId: mine.registrationId }, data: fields });
      else await tx.courseRegistration.create({ data: { ...fields, courseId: course.courseId, bundleGroup: group } });
    }
  });

  const saved = await courseRegistrationRepository.findBundleGroup(group);
  const view = courseRegistrationService.formatBundleRegistration(saved);
  if (body.sendPaymentEmail !== false) {
    courseRegistrationService.deliverInBackground("bank transfer instructions", () =>
      bankTransferEmails.sendPaymentInstructions({
        to: view.email,
        fullName: [view.firstName, view.lastName].filter(Boolean).join(" "),
        itemLabel: view.courseLabel,
        kindLabel: "Course bundle",
        amount: view.amountDueNow,
        extraRows: [
          ["Study option", optionLabel(`${option.format}_${option.mode}`)],
          ...(scheduleLabel ? [["Schedule", scheduleLabel]] : []),
          ...(paymentType !== "FULL_PAYMENT"
            ? [["Payment plan", `${PLAN_NAMES[paymentType]} (total ${currencyCode} ${view.amount.toLocaleString("en-US")})`]]
            : []),
        ],
        currencyCode,
        reference: view.reference,
        uploadUrl: courseRegistrationService.payLink(saved[0]),
      })
    );
  }
  return view;
}

/** Whether a bundle purchase can still be paid at its price (its discount is still running) */
async function assertPayable(group, at = new Date()) {
  const lead = group[0];
  if (!lead.bundleId) {
    throw new ConflictError("This bundle offer was removed. Please contact us to enroll.");
  }
  const bundle = await prisma.courseBundle.findUnique({ where: { bundleId: lead.bundleId } });
  const side = pricing.sideFor(lead.paymentType);
  if (!bundle || !pricing.isSideRunning(bundle, side, at)) {
    throw new ConflictError(
      "This bundle offer has ended, so its price is no longer available. Please register again on the website for the current price, or contact us."
    );
  }
}

module.exports = {
  listForAdmin,
  getForAdmin,
  create,
  update,
  end,
  remove,
  listPublic,
  getPublic,
  register,
  assertPayable,
};
