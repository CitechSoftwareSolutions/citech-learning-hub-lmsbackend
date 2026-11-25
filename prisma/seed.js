const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
require('dotenv').config();

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

async function main() {
  console.log('Seeding CITECH LMS Database...');

  // 1. Create Admin User
  const adminUser = await prisma.user.upsert({
    where: { email: 'admin@citech.example' },
    update: {},
    create: {
      fullName: 'CITECH Admin',
      email: 'admin@citech.example',
      passwordHash: 'hashed_password_placeholder',
      role: 'ADMIN',
      status: 'ACTIVE',
    },
  });

  // 2. Create Student User & Record
  const studentUser = await prisma.user.upsert({
    where: { email: 'student@citech.example' },
    update: {},
    create: {
      fullName: 'Alex Rivera',
      email: 'student@citech.example',
      passwordHash: 'hashed_password_placeholder',
      role: 'STUDENT',
      status: 'ACTIVE',
    },
  });

  const student = await prisma.student.upsert({
    where: { userId: studentUser.userId },
    update: {},
    create: {
      userId: studentUser.userId,
      studentCode: 'STU-2026-001',
    },
  });

  // 3. Create Course
  const course = await prisma.course.upsert({
    where: { courseId: 1 },
    update: {
      courseName: 'Foundations of Data Analysis',
      description: 'A practical introduction to numbers, statistics and spreadsheets for everyday analysis.',
      price: 499.99,
      durationWeeks: 12,
      status: 'ACTIVE',
    },
    create: {
      courseId: 1,
      courseName: 'Foundations of Data Analysis',
      description: 'A practical introduction to numbers, statistics and spreadsheets for everyday analysis.',
      price: 499.99,
      durationWeeks: 12,
      status: 'ACTIVE',
    },
  });

  // 4. Create Modules
  const modNumbers = await prisma.module.upsert({
    where: { moduleId: 101 },
    update: { moduleName: 'Numbers & Percentages', moduleOrder: 1, status: 'ACTIVE' },
    create: {
      moduleId: 101,
      courseId: course.courseId,
      moduleName: 'Numbers & Percentages',
      moduleOrder: 1,
      description: 'Working confidently with fractions, ratios and percentages.',
      status: 'ACTIVE',
    },
  });

  const modStats = await prisma.module.upsert({
    where: { moduleId: 102 },
    update: { moduleName: 'Descriptive Statistics', moduleOrder: 2, status: 'ACTIVE' },
    create: {
      moduleId: 102,
      courseId: course.courseId,
      moduleName: 'Descriptive Statistics',
      moduleOrder: 2,
      description: 'Averages, spread and summarising data.',
      status: 'ACTIVE',
    },
  });

  const modCharts = await prisma.module.upsert({
    where: { moduleId: 103 },
    update: { moduleName: 'Charts & Interpretation', moduleOrder: 3, status: 'ACTIVE' },
    create: {
      moduleId: 103,
      courseId: course.courseId,
      moduleName: 'Charts & Interpretation',
      moduleOrder: 3,
      description: 'Choosing and reading charts, and spotting misleading ones.',
      status: 'ACTIVE',
    },
  });

  // 4b. Create Batches
  const batchA = await prisma.batch.upsert({
    where: { batchId: 1 },
    update: { batchName: 'Batch A - Fall 2023', status: 'ACTIVE' },
    create: {
      batchId: 1,
      courseId: course.courseId,
      batchName: 'Batch A - Fall 2023',
      startDate: new Date('2023-09-01'),
      endDate: new Date('2023-12-31'),
      capacity: 50,
      accessStatus: 'OPEN',
      status: 'ACTIVE',
    },
  });

  const batchB = await prisma.batch.upsert({
    where: { batchId: 2 },
    update: { batchName: 'Batch B - Spring 2024', status: 'ACTIVE' },
    create: {
      batchId: 2,
      courseId: course.courseId,
      batchName: 'Batch B - Spring 2024',
      startDate: new Date('2024-01-15'),
      endDate: new Date('2024-05-30'),
      capacity: 60,
      accessStatus: 'OPEN',
      status: 'ACTIVE',
    },
  });

  const batchC = await prisma.batch.upsert({
    where: { batchId: 3 },
    update: { batchName: 'Batch C - Winter 2023', status: 'ACTIVE' },
    create: {
      batchId: 3,
      courseId: course.courseId,
      batchName: 'Batch C - Winter 2023',
      startDate: new Date('2023-11-01'),
      endDate: new Date('2024-02-28'),
      capacity: 40,
      accessStatus: 'OPEN',
      status: 'ACTIVE',
    },
  });

  // 4c. Create Initial Lecture Recordings
  const existingRecordings = await prisma.lectureMaterial.count({ where: { materialType: 'VIDEO' } });
  if (existingRecordings === 0) {
    await prisma.lectureMaterial.createMany({
      data: [
        {
          materialId: 1,
          moduleId: modStats.moduleId,
          batchId: batchA.batchId,
          materialType: 'VIDEO',
          title: 'Measures of Central Tendency',
          description: 'Mean, median and mode: how to calculate them and when to use each one.',
          fileUrl: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4',
          thumbnailUrl: null,
          durationSecs: 4500,
          version: 1,
          visibility: 'VISIBLE',
          uploadedBy: adminUser.userId,
          status: 'ACTIVE',
          uploadedAt: new Date('2023-10-12T10:00:00Z'),
        },
        {
          materialId: 2,
          moduleId: modNumbers.moduleId,
          batchId: batchB.batchId,
          materialType: 'VIDEO',
          title: 'Percentages in Everyday Life',
          description: 'Discounts, interest and percentage change with worked examples.',
          fileUrl: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4',
          thumbnailUrl: null,
          durationSecs: 2700,
          version: 1,
          visibility: 'HIDDEN',
          uploadedBy: adminUser.userId,
          status: 'INACTIVE',
          uploadedAt: new Date('2023-10-10T14:30:00Z'),
        },
        {
          materialId: 3,
          moduleId: modCharts.moduleId,
          batchId: batchA.batchId,
          materialType: 'VIDEO',
          title: 'Reading Charts and Graphs',
          description: 'Bar charts, line graphs and histograms, and the questions to ask of each.',
          fileUrl: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4',
          thumbnailUrl: null,
          durationSecs: 3480,
          version: 1,
          visibility: 'VISIBLE',
          uploadedBy: adminUser.userId,
          status: 'ACTIVE',
          uploadedAt: new Date('2023-10-05T09:15:00Z'),
        },
        {
          materialId: 4,
          moduleId: modNumbers.moduleId,
          batchId: batchC.batchId,
          materialType: 'VIDEO',
          title: 'Ratios and Proportion',
          description: 'Scaling recipes, maps and budgets using ratios.',
          fileUrl: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4',
          thumbnailUrl: null,
          durationSecs: 5400,
          version: 1,
          visibility: 'VISIBLE',
          uploadedBy: adminUser.userId,
          status: 'ACTIVE',
          uploadedAt: new Date('2023-09-28T11:45:00Z'),
        },
      ],
    });
  }

  // 5. Seed Question Bank Questions
  const q1 = await prisma.questionBank.create({
    data: {
      courseId: course.courseId,
      moduleId: modNumbers.moduleId,
      category: 'modular',
      questionText:
        'A course fee rose from 40,000 to 46,000. By what percentage did the fee increase?',
      questionType: 'MCQ',
      marks: 1.0,
      createdBy: adminUser.userId,
      status: 'ACTIVE',
      explanation:
        'Percentage change = (new - original) / original x 100 = 6,000 / 40,000 x 100 = 15%.',
      options: {
        create: [
          {
            optionText: '15%',
            isCorrect: true,
            explanation:
              'Correct. The increase (6,000) divided by the original fee (40,000) is 0.15, or 15%.',
          },
          {
            optionText: '13%',
            isCorrect: false,
            explanation:
              'Incorrect. This divides the increase by the new fee instead of the original fee.',
          },
          {
            optionText: '6%',
            isCorrect: false,
            explanation:
              'Incorrect. 6 is the increase in thousands, not a percentage.',
          },
          {
            optionText: '115%',
            isCorrect: false,
            explanation:
              'Incorrect. 115% is the new fee as a percentage of the original fee.',
          },
        ],
      },
    },
  });

  const q2 = await prisma.questionBank.create({
    data: {
      courseId: course.courseId,
      moduleId: modStats.moduleId,
      category: 'modular',
      questionText:
        'The test scores of five learners are 12, 15, 15, 18 and 40. Which measure best describes a typical score?',
      questionType: 'MCQ',
      marks: 1.0,
      createdBy: adminUser.userId,
      status: 'ACTIVE',
      explanation:
        'The value 40 is an outlier that pulls the mean upwards. The median (15) is not affected by it, so it better describes a typical score.',
      options: {
        create: [
          {
            optionText: 'The median, 15',
            isCorrect: true,
            explanation:
              'Correct. The median is resistant to the outlier (40) and sits in the middle of the typical scores.',
          },
          {
            optionText: 'The mean, 20',
            isCorrect: false,
            explanation:
              'Incorrect. The mean is pulled upwards by the outlier and is higher than four of the five scores.',
          },
          {
            optionText: 'The range, 28',
            isCorrect: false,
            explanation:
              'Incorrect. The range measures spread, not a typical value.',
          },
          {
            optionText: 'The maximum, 40',
            isCorrect: false,
            explanation:
              'Incorrect. The maximum is the outlier itself.',
          },
        ],
      },
    },
  });

  const q3 = await prisma.questionBank.create({
    data: {
      courseId: course.courseId,
      moduleId: null,
      category: 'final',
      questionText:
        "A chart's vertical axis starts at 90 instead of 0. What is the most likely effect on the reader?",
      questionType: 'MCQ',
      marks: 1.0,
      createdBy: adminUser.userId,
      status: 'ACTIVE',
      explanation:
        'Truncating an axis exaggerates small differences, so bars or lines look far more different than they really are.',
      options: {
        create: [
          {
            optionText: 'Small differences look much larger than they are',
            isCorrect: true,
            explanation:
              'Correct. A truncated axis magnifies the visual gap between values.',
          },
          {
            optionText: 'The values are shown more accurately',
            isCorrect: false,
            explanation:
              'Incorrect. The values are the same; only how they look changes, and it can mislead.',
          },
          {
            optionText: 'Large differences look smaller',
            isCorrect: false,
            explanation:
              'Incorrect. Truncation has the opposite effect.',
          },
          {
            optionText: 'It has no effect on interpretation',
            isCorrect: false,
            explanation:
              'Incorrect. Axis choice strongly affects how readers judge differences.',
          },
        ],
      },
    },
  });

  console.log('Seeding completed successfully!');
  console.log({ courseId: course.courseId, studentId: student.studentId, questionsCreated: 3 });
}

main()
  .catch((e) => {
    console.error('Seeding error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
