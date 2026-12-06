/**
 * LOCAL DEVELOPMENT ONLY: demo data for trying the live classroom.
 *
 * Creates (or refreshes) a live-classroom batch with classes today, two students
 * enrolled in it, a lecturer who teaches it, and two live workshops (one paid,
 * one free). Every account below uses the password DEMO_PASSWORD.
 *
 *   node scripts/seed_live_demo.js
 *
 * Refuses to run when NODE_ENV=production or the database is not on this machine.
 */
const bcrypt = require("bcryptjs");
const prisma = require("../src/config/db");

const DEMO_PASSWORD = "Demo@12345";
const ACCOUNTS = {
  lecturer: { email: "lecturer@citech.example", fullName: "Demo Lecturer" },
  students: [
    { email: "student1@citech.example", fullName: "Demo Student One", code: "DEMO-001" },
    { email: "student2@citech.example", fullName: "Demo Student Two", code: "DEMO-002" },
  ],
};

function assertLocal() {
  const url = process.env.DATABASE_URL || "";
  if (process.env.NODE_ENV === "production" || !/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
    console.error("Refusing to seed demo data: this is only for a local development database.");
    process.exit(1);
  }
}

async function upsertUser({ email, fullName, role }, passwordHash) {
  return prisma.user.upsert({
    where: { email },
    update: { fullName, passwordHash, status: "ACTIVE", role },
    create: { email, fullName, passwordHash, role, status: "ACTIVE" },
  });
}

async function main() {
  assertLocal();
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 12);
  const now = Date.now();
  const at = (minutes) => new Date(now + minutes * 60000);

  const course = await prisma.course.findFirst({ where: { status: "ACTIVE" }, orderBy: { courseId: "asc" } });
  if (!course) throw new Error("No active course: run scripts/seed_courses.js first");

  // Batch (every batch holds its classes in the live classroom)
  let batch = await prisma.batch.findFirst({ where: { batchName: "Live Demo Batch" } });
  if (!batch) {
    batch = await prisma.batch.create({
      data: {
        courseId: course.courseId,
        batchName: "Live Demo Batch",
        batchType: "CORE_THEORY",
        capacity: 100,
        accessStatus: "OPEN",
        status: "ACTIVE",
        startDate: at(-24 * 60),
        endDate: at(60 * 24 * 60),
      },
    });
  }

  // Classes: one open now (started 5 minutes ago, 3 hours long), one tomorrow
  await prisma.courseSession.deleteMany({ where: { batchId: batch.batchId } });
  await prisma.courseSession.createMany({
    data: [
      { batchId: batch.batchId, sessionNumber: 1, title: "Live class (open now)", scheduledStartAt: at(-5), scheduledEndAt: at(175), timezone: "Asia/Colombo" },
      { batchId: batch.batchId, sessionNumber: 2, title: "Live class (tomorrow)", scheduledStartAt: at(24 * 60), scheduledEndAt: at(24 * 60 + 120), timezone: "Asia/Colombo" },
    ],
  });

  // Students
  for (const s of ACCOUNTS.students) {
    const user = await upsertUser({ ...s, role: "STUDENT" }, passwordHash);
    const student = await prisma.student.upsert({
      where: { userId: user.userId },
      update: {},
      create: { userId: user.userId, studentCode: s.code, registrationSource: "ADMIN_MANUAL" },
    });
    await prisma.enrollment.upsert({
      where: { studentId_batchId: { studentId: student.studentId, batchId: batch.batchId } },
      update: { status: "ACTIVE", accessStatus: "OPEN" },
      create: { studentId: student.studentId, batchId: batch.batchId, status: "ACTIVE", accessStatus: "OPEN" },
    });
  }

  // Lecturer teaching the batch
  const lecturerUser = await upsertUser({ ...ACCOUNTS.lecturer, role: "INSTRUCTOR" }, passwordHash);
  const instructor = await prisma.instructor.upsert({
    where: { userId: lecturerUser.userId },
    update: {},
    create: { userId: lecturerUser.userId, specialization: "Demo subject" },
  });
  await prisma.lecturerAssignment.deleteMany({ where: { instructorId: instructor.instructorId, batchId: batch.batchId } });
  await prisma.lecturerAssignment.create({
    data: { instructorId: instructor.instructorId, courseId: course.courseId, batchId: batch.batchId },
  });

  // Workshops: a paid one and a free one; students with a seat join the room
  const admin = await prisma.user.findFirst({ where: { role: "ADMIN" } });
  for (const w of [
    { title: "Live Demo Workshop (paid)", price: 2500 },
    { title: "Live Demo Workshop (free)", price: 0 },
  ]) {
    const existing = await prisma.workshop.findFirst({ where: { title: w.title } });
    const data = {
      title: w.title,
      description: "Demo workshop for trying the live classroom.",
      startsAt: at(-5),
      endsAt: at(115),
      venue: "Online (CITECH live classroom)",
      price: w.price,
      totalSlots: 100,
      status: "PUBLISHED",
      liveRoomEnabled: true,
      hostInstructorId: instructor.instructorId,
    };
    const workshop = existing
      ? await prisma.workshop.update({ where: { workshopId: existing.workshopId }, data })
      : await prisma.workshop.create({ data: { ...data, createdBy: admin.userId } });

    // Demo Student One has a paid seat
    const studentOne = await prisma.student.findUnique({ where: { studentCode: "DEMO-001" } });
    const seat = await prisma.workshopBooking.findFirst({ where: { workshopId: workshop.workshopId, studentId: studentOne.studentId } });
    if (!seat) {
      await prisma.workshopBooking.create({
        data: {
          workshopId: workshop.workshopId,
          studentId: studentOne.studentId,
          source: "LMS",
          firstName: "Demo",
          lastName: "Student One",
          email: ACCOUNTS.students[0].email,
          amount: w.price,
          currencyCode: "LKR",
          status: "PAID",
          slotNumber: 1,
          paidAt: new Date(),
        },
      });
    }
  }

  console.log("Live classroom demo data is ready.");
  console.log(`Lecturer: ${ACCOUNTS.lecturer.email}`);
  for (const s of ACCOUNTS.students) console.log(`Student:  ${s.email}`);
  console.log("Password for all of them: see DEMO_PASSWORD in scripts/seed_live_demo.js");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
