const prisma = require("../src/config/db");

// SAMPLE COURSES for a fresh development database. Edit or replace before seeding production.
const COURSES_TO_SEED = [
  {
    courseId: 1,
    courseName: "Foundations of Data Analysis",
    description: "A practical introduction to numbers, statistics and spreadsheets for everyday analysis.",
    price: 30000.00,
    durationWeeks: 12,
    status: "ACTIVE",
    currencyCode: "LKR",
  },
  {
    courseId: 2,
    courseName: "Professional Communication Skills",
    description: "Write clearly, present confidently and communicate effectively at work.",
    price: 25000.00,
    durationWeeks: 8,
    status: "ACTIVE",
    currencyCode: "LKR",
  },
  {
    courseId: 3,
    courseName: "Introduction to Programming",
    description: "Learn the fundamentals of programming through hands-on exercises and small projects.",
    price: 40000.00,
    durationWeeks: 16,
    status: "ACTIVE",
    currencyCode: "LKR",
  },
  {
    courseId: 4,
    courseName: "Exam Preparation Package",
    description: "Structured revision, practice questions and full mock exams to get you exam-ready.",
    price: 35000.00,
    durationWeeks: 10,
    status: "ACTIVE",
    currencyCode: "LKR",
  },
  {
    courseId: 5,
    courseName: "Project Management Essentials",
    description: "Plan, schedule and deliver projects using proven tools and techniques.",
    price: 30000.00,
    durationWeeks: 8,
    status: "ACTIVE",
    currencyCode: "LKR",
  },
  {
    courseId: 6,
    courseName: "One-to-One Tutoring",
    description: "Personalised one-to-one sessions tailored to your goals, with detailed feedback.",
    price: 60000.00,
    durationWeeks: 12,
    status: "ACTIVE",
    currencyCode: "LKR",
  },
];

async function seedCourses() {
  console.log("Seeding sample courses...");
  for (const c of COURSES_TO_SEED) {
    const upserted = await prisma.course.upsert({
      where: { courseId: c.courseId },
      update: {
        courseName: c.courseName,
        description: c.description,
        price: c.price,
        durationWeeks: c.durationWeeks,
        status: c.status,
        currencyCode: c.currencyCode,
      },
      create: c,
    });
    console.log(`✅ Upserted course: [${upserted.courseId}] ${upserted.courseName}`);
  }
  console.log("All courses successfully seeded!");
}

seedCourses()
  .catch((err) => {
    console.error("❌ Error seeding courses:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
