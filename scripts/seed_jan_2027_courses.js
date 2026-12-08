/**
 * The January 2027 intake: Pre-Medicine Program (PM), Probability & Statistics (PS) and
 * Programming Fundamentals (PF), with their early-bird offers, payment plans and first batches
 * (<reference>-JAN-B01).
 *
 * Safe to run more than once: each course is found by its reference (PF also by its old name,
 * "Foundation of Computer Programming", which it replaces) and updated rather than duplicated.
 *
 *   node scripts/seed_jan_2027_courses.js
 */
require("dotenv").config({ quiet: true });
const prisma = require("../src/config/db");

// Early bird closes 10 Dec 2026 at 23:59 Sri Lanka time
const EARLY_BIRD_ENDS = new Date("2026-12-10T23:59:00+05:30");

const COURSES = [
  {
    code: "PF",
    oldNames: ["Foundation of Computer Programming"],
    courseName: "Programming Fundamentals",
    synopsis:
      "Learn to code with C. A beginner-friendly 12-week course that takes you from how computers and programs work to writing your own C programs with decisions, loops, functions, arrays and strings. No prior IT knowledge needed.",
    level: "Foundation",
    instructor: null, // keep the current one
    whoCanApply: ["Very Beginners", "University Freshers", "No Prior IT Knowledge"],
    durationWeeks: 12,
    price: 9000,
    offerPrice: 7500,
    modules: [
      // The existing modules that hold materials are renamed into the new outline, not replaced
      { name: "How programs & computers work", from: ["Introduction to Programming"] },
      { name: "Problem solving & flowcharts", from: ["Flowcharts"] },
      { name: "Variables & data types" },
      { name: "Operators & input / output" },
      { name: "Decisions: if / else / switch" },
      { name: "Loops: for, while, do-while" },
      { name: "Functions" },
      { name: "Arrays & strings" },
    ],
  },
  {
    code: "PS",
    courseName: "Probability & Statistics",
    synopsis:
      "Data and chance, made simple. A 12-week course for beginners and university freshers covering descriptive statistics, charts, probability, Bayes' theorem, probability distributions, sampling and hypothesis testing. No advanced maths needed.",
    level: "Foundation",
    instructor: "CITECH Learning Hub Faculty",
    whoCanApply: ["Beginners to Statistics", "University Freshers", "No Advanced Maths Needed"],
    durationWeeks: 12,
    price: 9000,
    offerPrice: 7500,
    modules: [
      { name: "Descriptive statistics" },
      { name: "Data visualisation & charts" },
      { name: "Probability basics" },
      { name: "Conditional probability" },
      { name: "Bayes' theorem" },
      { name: "Probability distributions" },
      { name: "Sampling & estimation" },
      { name: "Hypothesis testing" },
    ],
  },
  {
    code: "PM",
    courseName: "Pre-Medicine Program",
    synopsis:
      "Step into medical faculty with confidence. A 3-month program for new medical students that builds the foundations before your first lecture: medical terminology, anatomy, physiology, biochemistry, cell biology and genetics, study skills, communication and exam strategies.",
    level: "Foundation",
    instructor: "CITECH Learning Hub Faculty",
    whoCanApply: ["New Medical Students", "Joining Medical Faculties", "Future Doctors"],
    durationWeeks: 12,
    price: 12000,
    offerPrice: 10000,
    modules: [
      { name: "Medical terminology" },
      { name: "Human anatomy basics" },
      { name: "Physiology fundamentals" },
      { name: "Biochemistry essentials" },
      { name: "Cell biology & genetics" },
      { name: "Study skills for med school" },
      { name: "Communication skills" },
      { name: "Exam & revision strategies" },
    ],
  },
];

const META = /<!--\s*METADATA:\s*(\{[\s\S]*?\})\s*-->/i;

function describe(course, existingDescription) {
  let meta = {};
  const match = existingDescription && existingDescription.match(META);
  if (match) {
    try {
      meta = JSON.parse(match[1]);
    } catch {
      meta = {};
    }
  }
  const tag = {
    instructor: course.instructor || meta.instructor || "CITECH Learning Hub Faculty",
    level: course.level,
    deliveryModes: ["Online"],
    whoCanApply: course.whoCanApply,
  };
  return `${course.synopsis}\n\n<!-- METADATA: ${JSON.stringify(tag)} -->`;
}

async function upsertCourse(c, adminId) {
  let course =
    (await prisma.course.findUnique({ where: { courseCode: c.code } })) ||
    (c.oldNames ? await prisma.course.findFirst({ where: { courseName: { in: c.oldNames } } }) : null);

  const data = {
    courseName: c.courseName,
    courseCode: c.code,
    description: describe(c, course?.description),
    price: c.price,
    durationWeeks: c.durationWeeks,
    status: "ACTIVE",
    currencyCode: "LKR",
    isFree: false,
    isFeatured: true,
    featuredAt: new Date(),
  };
  course = course
    ? await prisma.course.update({ where: { courseId: course.courseId }, data })
    : await prisma.course.create({ data });
  const courseId = course.courseId;

  // Online group only
  await prisma.courseDeliveryOption.deleteMany({ where: { courseId, NOT: { format: "ONLINE", mode: "GROUP" } } });
  await prisma.courseDeliveryOption.upsert({
    where: { courseId_format_mode: { courseId, format: "ONLINE", mode: "GROUP" } },
    update: { price: c.price, isActive: true },
    create: { courseId, format: "ONLINE", mode: "GROUP", price: c.price, isActive: true },
  });

  // Full fee, 2 installments or monthly
  for (const paymentType of ["FULL_PAYMENT", "TWO_INSTALLMENTS", "MONTHLY"]) {
    await prisma.coursePaymentOption.upsert({
      where: { courseId_paymentType: { courseId, paymentType } },
      update: { isEnabled: true },
      create: { courseId, paymentType, isEnabled: true },
    });
  }

  // Modules: rename matching ones (they may hold materials), add the rest, hide leftovers
  const existing = await prisma.module.findMany({ where: { courseId } });
  const used = new Set();
  for (const [i, m] of c.modules.entries()) {
    const match = existing.find((e) => !used.has(e.moduleId) && (e.moduleName === m.name || (m.from || []).includes(e.moduleName)));
    if (match) {
      used.add(match.moduleId);
      await prisma.module.update({ where: { moduleId: match.moduleId }, data: { moduleName: m.name, moduleOrder: i + 1, status: "ACTIVE" } });
    } else {
      const created = await prisma.module.create({ data: { courseId, moduleName: m.name, moduleOrder: i + 1, status: "ACTIVE" } });
      used.add(created.moduleId);
    }
  }
  let extra = c.modules.length;
  for (const e of existing.filter((x) => !used.has(x.moduleId))) {
    extra += 1;
    await prisma.module.update({ where: { moduleId: e.moduleId }, data: { status: "INACTIVE", moduleOrder: extra } });
  }

  // Early-bird offer (full payment only), until 10 Dec
  const now = new Date();
  const running = await prisma.courseOffer.findFirst({
    where: { courseId, cancelledAt: null, endsAt: { gt: now } },
  });
  const offerData = {
    label: "Early Bird",
    offerType: "EARLY_BIRD",
    seatLimit: null,
    fullPaymentOnly: true,
    endsAt: EARLY_BIRD_ENDS,
  };
  let offer;
  if (running) {
    offer = await prisma.courseOffer.update({ where: { offerId: running.offerId }, data: offerData });
    await prisma.courseOfferPrice.deleteMany({ where: { offerId: offer.offerId } });
  } else {
    offer = await prisma.courseOffer.create({ data: { ...offerData, courseId, startsAt: now, createdBy: adminId } });
  }
  await prisma.courseOfferPrice.create({ data: { offerId: offer.offerId, format: "ONLINE", mode: "GROUP", offerPrice: c.offerPrice } });

  // First batch: <reference>-JAN-B01
  const batchName = `${c.code}-JAN-B01`;
  const batch =
    (await prisma.batch.findFirst({ where: { courseId, batchName } })) ||
    (await prisma.batch.create({
      data: { courseId, batchName, capacity: 30, accessStatus: "OPEN", status: "ACTIVE" },
    }));

  // New registrations go to the January batch: older batches stop taking new students
  // (their current students keep their access)
  const closed = await prisma.batch.updateMany({
    where: { courseId, batchId: { not: batch.batchId }, accessStatus: "OPEN", NOT: { batchName: { startsWith: "Individual - " } } },
    data: { accessStatus: "CLOSED" },
  });

  return { courseId, code: c.code, name: c.courseName, batch: batch.batchName, offerId: offer.offerId, closedOlderBatches: closed.count };
}

(async () => {
  const admin = await prisma.user.findFirst({ where: { role: "ADMIN", email: { not: { startsWith: "zz-" } } }, orderBy: { userId: "asc" } });
  for (const c of COURSES) {
    console.log(await upsertCourse(c, admin?.userId ?? null));
  }
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
