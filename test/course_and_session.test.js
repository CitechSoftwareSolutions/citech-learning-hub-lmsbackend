const assert = require("assert");

// Import domain services
const sessionService = require("../src/services/session.service");
const examService = require("../src/services/exam.service");
const courseService = require("../src/services/course.service");

// Import repositories and DB client to mock
const batchRepo = require("../src/repositories/batch.repository");
const sessionRepo = require("../src/repositories/session.repository");
const examRepo = require("../src/repositories/exam.repository");
const courseRepo = require("../src/repositories/course.repository");
const prisma = require("../src/config/db");

// ============================================================================
// TEST 1: Course Validation (Academic Weeks, Currency Allow-list, Delivery Modes)
// ============================================================================
async function testCourseValidation() {
  console.log("Running Test 1: Course validation tests...");

  // 1. Missing or non-positive academic weeks
  let threw = false;
  try {
    await courseService.createCourse({
      courseName: "Test Course",
      price: 100,
      durationWeeks: 0,
      currencyCode: "GBP",
    });
  } catch (err) {
    threw = true;
    assert.match(err.message, /Academic Weeks/);
  }
  assert.strictEqual(threw, true, "Must reject durationWeeks < 1");

  // 2. Missing currency code on new course
  threw = false;
  try {
    await courseService.createCourse({
      courseName: "Test Course",
      price: 100,
      durationWeeks: 12,
    });
  } catch (err) {
    threw = true;
    assert.match(err.message, /Currency code is required/);
  }
  assert.strictEqual(threw, true, "Must reject missing currencyCode on new course");

  // 3. Unsupported currency code (e.g. INR, JPY, CAD)
  threw = false;
  try {
    await courseService.createCourse({
      courseName: "Test Course",
      price: 100,
      durationWeeks: 12,
      currencyCode: "INR",
    });
  } catch (err) {
    threw = true;
    assert.match(err.message, /Unsupported currency code/);
  }
  assert.strictEqual(threw, true, "Must reject non-allowlisted currency code");

  // 4. Invalid delivery mode
  threw = false;
  try {
    await courseService.createCourse({
      courseName: "Test Course",
      price: 100,
      durationWeeks: 12,
      currencyCode: "GBP",
      deliveryOptions: [{ mode: "HYBRID", price: 100 }],
    });
  } catch (err) {
    threw = true;
    assert.match(err.message, /Invalid delivery mode/);
  }
  assert.strictEqual(threw, true, "Must reject non-INDIVIDUAL/GROUP delivery mode");

  // 5. Allow-listed currencies (GBP, USD, EUR, LKR) accepted
  const origCreate = courseRepo.createCourse;
  for (const curr of ["GBP", "USD", "EUR", "LKR"]) {
    let capturedPayload = null;
    courseRepo.createCourse = async (payload) => {
      capturedPayload = payload;
      return { courseId: 1, ...payload };
    };
    await courseService.createCourse({
      courseName: `Test ${curr}`,
      price: 150,
      durationWeeks: 8,
      currencyCode: curr.toLowerCase(), // should normalize to uppercase
    });
    assert.strictEqual(capturedPayload.currencyCode, curr);
  }
  courseRepo.createCourse = origCreate;

  console.log("✓ Test 1 passed: Course validation enforces Academic Weeks, supported ISO currency allow-list, and delivery modes");
}

// ============================================================================
// TEST 2: Duplicate Schedule Generation Protection (409 Conflict)
// ============================================================================
async function testDuplicateScheduleGeneration() {
  console.log("Running Test 2: Duplicate schedule-generation test (409 Conflict)...");

  const origGetBatch = batchRepo.getBatchById;
  const origGetSessions = sessionRepo.getSessionsByBatchId;

  batchRepo.getBatchById = async () => ({ batchId: 501, batchName: "Batch 501" });

  // Simulate existing sessions present in batch
  sessionRepo.getSessionsByBatchId = async (batchId) => [
    { sessionId: 1, batchId, sessionNumber: 1, title: "Existing Session 1" },
  ];

  let threw = false;
  let statusCode = null;
  try {
    await sessionService.generateSchedule(501, {
      startDate: "2026-10-01",
      academicWeeks: 4,
      recurringDays: [6],
      startTime: "18:00",
      endTime: "20:00",
    });
  } catch (err) {
    threw = true;
    statusCode = err.statusCode;
    assert.strictEqual(err.message, "Sessions have already been generated for this batch.");
  }

  assert.strictEqual(threw, true, "Must throw when generating sessions for batch with existing sessions");
  assert.strictEqual(statusCode, 409, "Must return 409 Conflict status code");

  // Restore mocks
  batchRepo.getBatchById = origGetBatch;
  sessionRepo.getSessionsByBatchId = origGetSessions;

  console.log("✓ Test 2 passed: Duplicate schedule generation correctly rejected with 409 Conflict without destructive overwrites");
}

// ============================================================================
// TEST 3: First Reschedule Test
// ============================================================================
async function testFirstReschedule() {
  console.log("Running Test 3: First reschedule test...");

  const origGetSession = sessionRepo.getSessionById;
  const origReschedule = sessionRepo.rescheduleSession;

  const baselineStart = new Date("2026-10-10T18:00:00Z");
  const baselineEnd = new Date("2026-10-10T20:00:00Z");

  const mockSession = {
    sessionId: 201,
    batchId: 50,
    sessionNumber: 1,
    scheduledStartAt: baselineStart,
    scheduledEndAt: baselineEnd,
    originalStartAt: null,
    originalEndAt: null,
    status: "SCHEDULED",
  };

  sessionRepo.getSessionById = async () => mockSession;
  sessionRepo.rescheduleSession = async (id, data) => {
    // Mimic repository logic on first reschedule
    if (!mockSession.originalStartAt) {
      mockSession.originalStartAt = mockSession.scheduledStartAt;
      mockSession.originalEndAt = mockSession.scheduledEndAt;
    }
    mockSession.scheduledStartAt = data.scheduledStartAt;
    mockSession.scheduledEndAt = data.scheduledEndAt;
    mockSession.status = "RESCHEDULED";
    mockSession.rescheduleReason = data.rescheduleReason;
    return mockSession;
  };

  const newStart = new Date("2026-10-12T19:00:00Z");
  const newEnd = new Date("2026-10-12T21:00:00Z");

  const result = await sessionService.rescheduleSession(201, {
    scheduledStartAt: newStart.toISOString(),
    scheduledEndAt: newEnd.toISOString(),
    rescheduleReason: "Lecturer unavailable",
  });

  assert.strictEqual(result.status, "RESCHEDULED");
  assert.strictEqual(result.originalStartAt.getTime(), baselineStart.getTime(), "originalStartAt must equal baselineStart");
  assert.strictEqual(result.originalEndAt.getTime(), baselineEnd.getTime(), "originalEndAt must equal baselineEnd");
  assert.strictEqual(result.scheduledStartAt.getTime(), newStart.getTime(), "scheduledStartAt must update to newStart");
  assert.strictEqual(result.rescheduleReason, "Lecturer unavailable");

  sessionRepo.getSessionById = origGetSession;
  sessionRepo.rescheduleSession = origReschedule;

  console.log("✓ Test 3 passed: First reschedule sets RESCHEDULED status and captures original timestamps");
}

// ============================================================================
// TEST 4: Second Reschedule Preserving Original Timestamp Test
// ============================================================================
async function testSecondReschedulePreservingOriginalTimestamp() {
  console.log("Running Test 4: Second reschedule preserving original timestamp test...");

  const origGetSession = sessionRepo.getSessionById;
  const origReschedule = sessionRepo.rescheduleSession;

  const baselineStart = new Date("2026-10-10T18:00:00Z");
  const baselineEnd = new Date("2026-10-10T20:00:00Z");
  const firstRescheduleStart = new Date("2026-10-12T19:00:00Z");
  const firstRescheduleEnd = new Date("2026-10-12T21:00:00Z");

  // Mock session already rescheduled once
  const mockSession = {
    sessionId: 202,
    batchId: 50,
    sessionNumber: 2,
    scheduledStartAt: firstRescheduleStart,
    scheduledEndAt: firstRescheduleEnd,
    originalStartAt: baselineStart,
    originalEndAt: baselineEnd,
    status: "RESCHEDULED",
    rescheduleReason: "First reschedule",
  };

  sessionRepo.getSessionById = async () => mockSession;
  sessionRepo.rescheduleSession = async (id, data) => {
    // Only set original on FIRST reschedule:
    if (!mockSession.originalStartAt) {
      mockSession.originalStartAt = mockSession.scheduledStartAt;
      mockSession.originalEndAt = mockSession.scheduledEndAt;
    }
    mockSession.scheduledStartAt = data.scheduledStartAt;
    mockSession.scheduledEndAt = data.scheduledEndAt;
    mockSession.rescheduleReason = data.rescheduleReason;
    return mockSession;
  };

  const secondRescheduleStart = new Date("2026-10-15T18:30:00Z");
  const secondRescheduleEnd = new Date("2026-10-15T20:30:00Z");

  const result = await sessionService.rescheduleSession(202, {
    scheduledStartAt: secondRescheduleStart.toISOString(),
    scheduledEndAt: secondRescheduleEnd.toISOString(),
    rescheduleReason: "Second reschedule",
  });

  // Original timestamp must still be the true original baseline (Oct 10), NOT the first rescheduled date (Oct 12)
  assert.strictEqual(
    result.originalStartAt.getTime(),
    baselineStart.getTime(),
    "Second reschedule MUST NOT overwrite originalStartAt"
  );
  assert.strictEqual(
    result.originalEndAt.getTime(),
    baselineEnd.getTime(),
    "Second reschedule MUST NOT overwrite originalEndAt"
  );
  assert.strictEqual(result.scheduledStartAt.getTime(), secondRescheduleStart.getTime());
  assert.strictEqual(result.rescheduleReason, "Second reschedule");

  sessionRepo.getSessionById = origGetSession;
  sessionRepo.rescheduleSession = origReschedule;

  console.log("✓ Test 4 passed: Second reschedule successfully preserves the original baseline timestamp");
}

// ============================================================================
// TEST 5: HTTPS LiveUrl Validation Test
// ============================================================================
async function testHttpsLiveUrlValidation() {
  console.log("Running Test 5: HTTPS liveUrl validation test...");

  const { isValidHttpsUrl } = sessionService;

  // Valid HTTPS URLs
  assert.strictEqual(isValidHttpsUrl("https://zoom.us/j/123456789"), true);
  assert.strictEqual(isValidHttpsUrl("https://meet.google.com/abc-defg-hij"), true);
  assert.strictEqual(isValidHttpsUrl("https://teams.microsoft.com/l/meetup-join/123"), true);

  // Insecure / dangerous / disallowed protocols
  assert.strictEqual(isValidHttpsUrl("http://zoom.us/j/123456789"), false, "Must reject http://");
  assert.strictEqual(isValidHttpsUrl("javascript:alert(1)"), false, "Must reject javascript:");
  assert.strictEqual(isValidHttpsUrl("data:text/html,<script>alert(1)</script>"), false, "Must reject data:");
  assert.strictEqual(isValidHttpsUrl("ftp://files.example.com/live"), false, "Must reject ftp:");
  assert.strictEqual(isValidHttpsUrl("https://admin:secret@zoom.us/j/123"), false, "Must reject URLs with embedded credentials");
  assert.strictEqual(isValidHttpsUrl("not-a-url"), false, "Must reject malformed URL");
  assert.strictEqual(isValidHttpsUrl(""), false, "Must reject empty string");
  assert.strictEqual(isValidHttpsUrl(null), false, "Must reject null");

  // In session service: generating schedule with http:// liveUrl throws 400
  const origGetBatch = batchRepo.getBatchById;
  const origGetSessions = sessionRepo.getSessionsByBatchId;
  batchRepo.getBatchById = async () => ({ batchId: 301 });
  sessionRepo.getSessionsByBatchId = async () => [];

  let threw = false;
  try {
    await sessionService.generateSchedule(301, {
      startDate: "2026-10-01",
      academicWeeks: 2,
      startTime: "18:00",
      endTime: "20:00",
      liveUrl: "http://insecure-stream.com/live",
    });
  } catch (err) {
    threw = true;
    assert.match(err.message, /secure HTTPS URL/);
  }
  assert.strictEqual(threw, true, "Must reject http:// in generateSchedule");

  batchRepo.getBatchById = origGetBatch;
  sessionRepo.getSessionsByBatchId = origGetSessions;

  console.log("✓ Test 5 passed: HTTPS liveUrl validation rejects http, javascript, data, ftp, credentials, and malformed strings");
}

// ============================================================================
// TEST 6: Asia/Colombo Scheduling Test (18:00 Local Time, Multiple Weeks)
// ============================================================================
async function testAsiaColomboScheduling() {
  console.log("Running Test 6: Asia/Colombo weekly scheduling test...");

  const origGetBatch = batchRepo.getBatchById;
  const origGetSessions = sessionRepo.getSessionsByBatchId;
  const origCreateSessions = sessionRepo.createSessions;

  batchRepo.getBatchById = async () => ({ batchId: 401 });
  sessionRepo.getSessionsByBatchId = async () => []; // No existing sessions

  let createdSessions = [];
  sessionRepo.createSessions = async (sessions) => {
    createdSessions = sessions;
  };

  // Generate 4 weekly sessions starting Saturday 2026-09-12 at 18:00 Asia/Colombo
  await sessionService.generateSchedule(401, {
    startDate: "2026-09-12",
    academicWeeks: 4,
    recurringDays: [6], // Saturday
    startTime: "18:00",
    endTime: "20:00",
    timezone: "Asia/Colombo",
    liveUrl: "https://zoom.us/j/999888777",
  });

  assert.strictEqual(createdSessions.length, 4, "Should generate 4 sessions");

  const fmtColombo = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Colombo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  for (let i = 0; i < createdSessions.length; i++) {
    const s = createdSessions[i];
    assert.strictEqual(s.sessionNumber, i + 1);

    // Formatted local time in Asia/Colombo must be 18:00
    const localStartStr = fmtColombo.format(s.scheduledStartAt);
    assert.match(localStartStr, /18:00/, `Session ${i + 1} must start at 18:00 local Colombo time`);

    // In UTC, 18:00 Colombo (UTC+5:30) is 12:30 UTC
    assert.strictEqual(
      s.scheduledStartAt.toISOString().substring(11, 16),
      "12:30",
      `Session ${i + 1} UTC representation must be 12:30`
    );
  }

  batchRepo.getBatchById = origGetBatch;
  sessionRepo.getSessionsByBatchId = origGetSessions;
  sessionRepo.createSessions = origCreateSessions;

  console.log("✓ Test 6 passed: Asia/Colombo schedule preserves 18:00 local wall-clock time across multiple weeks");
}

// ============================================================================
// TEST 7: Europe/London DST Scheduling Test (Preserves 18:00 Across DST Boundary)
// ============================================================================
async function testEuropeLondonDstScheduling() {
  console.log("Running Test 7: Europe/London DST boundary scheduling test...");

  const origGetBatch = batchRepo.getBatchById;
  const origGetSessions = sessionRepo.getSessionsByBatchId;
  const origCreateSessions = sessionRepo.createSessions;

  batchRepo.getBatchById = async () => ({ batchId: 402 });
  sessionRepo.getSessionsByBatchId = async () => [];

  let createdSessions = [];
  sessionRepo.createSessions = async (sessions) => {
    createdSessions = sessions;
  };

  // UK DST in 2026 starts on Sunday, March 29, 2026 (GMT -> BST, UTC+0 -> UTC+1)
  // We schedule 3 Sunday sessions at 18:00 Europe/London:
  // Week 1: 2026-03-22 (Before DST: GMT, UTC+0)
  // Week 2: 2026-03-29 (Transition day: BST, UTC+1)
  // Week 3: 2026-04-05 (After DST: BST, UTC+1)
  await sessionService.generateSchedule(402, {
    startDate: "2026-03-22",
    academicWeeks: 3,
    recurringDays: [0], // Sunday
    startTime: "18:00",
    endTime: "20:00",
    timezone: "Europe/London",
  });

  assert.strictEqual(createdSessions.length, 3);

  const fmtLondon = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  // Week 1 (Before DST - March 22): 18:00 London = 18:00 UTC
  const s1 = createdSessions[0];
  assert.strictEqual(fmtLondon.format(s1.scheduledStartAt), "18:00", "Week 1 must be 18:00 London time");
  assert.strictEqual(s1.scheduledStartAt.toISOString(), "2026-03-22T18:00:00.000Z", "Week 1 UTC must be 18:00Z");

  // Week 2 (Transition day - March 29): 18:00 London = 17:00 UTC (BST is UTC+1)
  const s2 = createdSessions[1];
  assert.strictEqual(fmtLondon.format(s2.scheduledStartAt), "18:00", "Week 2 must be 18:00 London time");
  assert.strictEqual(s2.scheduledStartAt.toISOString(), "2026-03-29T17:00:00.000Z", "Week 2 UTC must be 17:00Z");

  // Week 3 (After DST - April 5): 18:00 London = 17:00 UTC (BST is UTC+1)
  const s3 = createdSessions[2];
  assert.strictEqual(fmtLondon.format(s3.scheduledStartAt), "18:00", "Week 3 must be 18:00 London time");
  assert.strictEqual(s3.scheduledStartAt.toISOString(), "2026-04-05T17:00:00.000Z", "Week 3 UTC must be 17:00Z");

  batchRepo.getBatchById = origGetBatch;
  sessionRepo.getSessionsByBatchId = origGetSessions;
  sessionRepo.createSessions = origCreateSessions;

  console.log("✓ Test 7 passed: Europe/London recurring sessions remain at exactly 18:00 local time before and after DST transition");
}

// ============================================================================
// TEST 8: Exam createdBy Behavior Test (Required & Admin User Populated)
// ============================================================================
async function testExamCreatedByBehavior() {
  console.log("Running Test 8: Exam createdBy behavior test...");

  const origGetBatch = batchRepo.getBatchById;
  const origCreateExam = examRepo.createExam;

  batchRepo.getBatchById = async () => ({ batchId: 601 });

  // 1. Calling createExam without userId must be rejected with 401
  let threw = false;
  let statusCode = null;
  try {
    await examService.createExam(601, {
      title: "Batch Mock Exam",
      startAt: "2026-11-01T10:00:00Z",
      endAt: "2026-11-01T12:00:00Z",
    });
  } catch (err) {
    threw = true;
    statusCode = err.statusCode;
    assert.match(err.message, /Authenticated user ID is required/);
  }
  assert.strictEqual(threw, true, "Must reject exam creation without userId");
  assert.strictEqual(statusCode, 401);

  // 2. Calling createExam with authenticated admin userId populates createdBy
  let capturedExamPayload = null;
  examRepo.createExam = async (payload) => {
    capturedExamPayload = payload;
    return { examId: 99, ...payload };
  };

  const created = await examService.createExam(
    601,
    {
      title: "Batch Mock Exam",
      startAt: "2026-11-01T10:00:00Z",
      endAt: "2026-11-01T12:00:00Z",
      examType: "MOCK",
      totalMarks: 100,
      passMarks: 50,
    },
    42 // userId from authenticated req.user
  );

  assert.strictEqual(created.createdBy, 42, "Exam.createdBy must be populated with authenticated userId");
  assert.strictEqual(capturedExamPayload.createdBy, 42);
  assert.strictEqual(capturedExamPayload.status, "DRAFT");

  // Restore mocks
  batchRepo.getBatchById = origGetBatch;
  examRepo.createExam = origCreateExam;

  console.log("✓ Test 8 passed: Exam.createdBy remains strictly required and correctly populated with authenticated admin user");
}

// ============================================================================
// TEST 9: Direct Database Error Surfacing (Zero Raw SQL Fallbacks)
// ============================================================================
async function testExtensionFallbackGuardProtection() {
  console.log("Running Test 9: Direct database error surfacing test (No legacy raw SQL fallbacks)...");

  const origTransaction = prisma.$transaction;
  const origQueryRawUnsafe = prisma.$queryRawUnsafe;
  const origCourseCreate = prisma.course.create;

  let rawQueryExecuted = false;
  prisma.$queryRawUnsafe = async () => {
    rawQueryExecuted = true;
    return [{ courseId: 1, courseName: "Fallback Course", price: "100.00", durationWeeks: 4, status: "DRAFT", createdAt: new Date() }];
  };

  // Mock Prisma transaction to fail with database error (P2021)
  const schemaMissingError = new Error('relation "course_delivery_options" does not exist');
  schemaMissingError.code = "P2021";

  prisma.$transaction = async () => {
    throw schemaMissingError;
  };

  const extensionTestCases = [
    {
      name: "createCourseWithRelations surfaces database error directly",
      args: [{ courseName: "Test", price: 100, durationWeeks: 4, currencyCode: "GBP" }, [], [], null, [], []],
    },
  ];

  for (const tc of extensionTestCases) {
    rawQueryExecuted = false;
    let threw = false;
    let errorCode = null;
    try {
      await courseRepo.createCourseWithRelations(...tc.args);
    } catch (err) {
      threw = true;
      errorCode = err.code;
    }
    assert.strictEqual(threw, true, `Must throw when ${tc.name}`);
    assert.strictEqual(errorCode, "P2021", `Must propagate database error directly when ${tc.name}`);
    assert.strictEqual(rawQueryExecuted, false, `Must NEVER execute legacy raw query write when ${tc.name}`);
  }

  // Test createCourse surfaces P2022 directly without raw SQL
  prisma.course.create = async () => {
    const colErr = new Error('column "currency_code" does not exist');
    colErr.code = "P2022";
    throw colErr;
  };

  rawQueryExecuted = false;
  let threw = false;
  let errorCode = null;
  try {
    await courseRepo.createCourse({ courseName: "Test", price: 100, durationWeeks: 4, currencyCode: "GBP" });
  } catch (err) {
    threw = true;
    errorCode = err.code;
  }
  assert.strictEqual(threw, true, "Must throw on createCourse when database error occurs");
  assert.strictEqual(errorCode, "P2022", "Must propagate P2022 directly");
  assert.strictEqual(rawQueryExecuted, false, "Must not execute raw fallback write in createCourse");

  // Test updateCourse surfaces P2021 directly without raw SQL
  rawQueryExecuted = false;
  threw = false;
  errorCode = null;
  try {
    await courseRepo.updateCourse(1, { currencyCode: "USD" }, null, null);
  } catch (err) {
    threw = true;
    errorCode = err.code;
  }
  assert.strictEqual(threw, true, "Must throw on updateCourse when database error occurs");
  assert.strictEqual(errorCode, "P2021", "Must propagate P2021 directly");
  assert.strictEqual(rawQueryExecuted, false, "Must NEVER execute legacy raw query write in updateCourse");

  // Restore Prisma mocks
  prisma.$transaction = origTransaction;
  prisma.$queryRawUnsafe = origQueryRawUnsafe;
  prisma.course.create = origCourseCreate;

  console.log("✓ Test 9 passed: Database errors are surfaced directly without silent legacy raw SQL fallbacks");
}

// ============================================================================
// TEST 10: Exam Marks, Derived Duration, Status, and Course Transaction Rollback
// ============================================================================
async function testExamMarksDurationStatusAndRollback() {
  console.log("Running Test 10: Exam marks, derived duration, status, and transaction rollback...");

  const origGetBatch = batchRepo.getBatchById;
  const origCreateExam = examRepo.createExam;
  batchRepo.getBatchById = async () => ({ batchId: 701 });

  let capturedExamPayload = null;
  examRepo.createExam = async (payload) => {
    capturedExamPayload = payload;
    return { examId: 101, ...payload };
  };

  const validBase = {
    title: "Final Mock Exam",
    startAt: "2026-11-01T09:00:00Z",
    endAt: "2026-11-01T11:00:00Z", // 120 minutes
    totalMarks: 100,
    passMarks: 50,
  };

  // A. Missing totalMarks is rejected
  let threw = false;
  try {
    const { totalMarks, ...withoutTotal } = validBase;
    await examService.createExam(701, withoutTotal, 1);
  } catch (err) {
    threw = true;
    assert.match(err.message, /totalMarks is required/);
  }
  assert.strictEqual(threw, true, "Missing totalMarks must be rejected");

  // A2. totalMarks <= 0 is rejected
  threw = false;
  try {
    await examService.createExam(701, { ...validBase, totalMarks: 0 }, 1);
  } catch (err) {
    threw = true;
    assert.match(err.message, /totalMarks must be strictly greater than 0/);
  }
  assert.strictEqual(threw, true, "totalMarks <= 0 must be rejected");

  // B. Missing passMarks is rejected
  threw = false;
  try {
    const { passMarks, ...withoutPass } = validBase;
    await examService.createExam(701, withoutPass, 1);
  } catch (err) {
    threw = true;
    assert.match(err.message, /passMarks is required/);
  }
  assert.strictEqual(threw, true, "Missing passMarks must be rejected");

  // B2. passMarks < 0 is rejected
  threw = false;
  try {
    await examService.createExam(701, { ...validBase, passMarks: -5 }, 1);
  } catch (err) {
    threw = true;
    assert.match(err.message, /passMarks must be non-negative/);
  }
  assert.strictEqual(threw, true, "passMarks < 0 must be rejected");

  // C. passMarks > totalMarks is rejected
  threw = false;
  try {
    await examService.createExam(701, { ...validBase, totalMarks: 80, passMarks: 85 }, 1);
  } catch (err) {
    threw = true;
    assert.match(err.message, /cannot exceed totalMarks/);
  }
  assert.strictEqual(threw, true, "passMarks > totalMarks must be rejected");

  // D. durationMins is calculated correctly from startAt/endAt
  // Test case 1: 09:00 -> 11:00 = 120 mins
  capturedExamPayload = null;
  await examService.createExam(701, validBase, 1);
  assert.strictEqual(capturedExamPayload.durationMins, 120, "09:00 to 11:00 must derive 120 durationMins");

  // Test case 2: 09:30 -> 11:00 = 90 mins
  capturedExamPayload = null;
  await examService.createExam(701, {
    ...validBase,
    startAt: "2026-11-01T09:30:00Z",
    endAt: "2026-11-01T11:00:00Z",
  }, 1);
  assert.strictEqual(capturedExamPayload.durationMins, 90, "09:30 to 11:00 must derive 90 durationMins");

  // E. endAt <= startAt is rejected
  threw = false;
  try {
    await examService.createExam(701, {
      ...validBase,
      startAt: "2026-11-01T11:00:00Z",
      endAt: "2026-11-01T09:00:00Z",
    }, 1);
  } catch (err) {
    threw = true;
    assert.match(err.message, /endAt must be strictly after startAt/);
  }
  assert.strictEqual(threw, true, "endAt <= startAt must be rejected");

  // Equal timestamps rejected
  threw = false;
  try {
    await examService.createExam(701, {
      ...validBase,
      startAt: "2026-11-01T10:00:00Z",
      endAt: "2026-11-01T10:00:00Z",
    }, 1);
  } catch (err) {
    threw = true;
    assert.match(err.message, /endAt must be strictly after startAt/);
  }
  assert.strictEqual(threw, true, "Equal startAt and endAt must be rejected");

  // F. explicitly created exam receives intended status (default DRAFT)
  assert.strictEqual(capturedExamPayload.status, "DRAFT", "New batch exam receives DRAFT status");

  // Also in createCourse with initialBatch.exams:
  // Missing totalMarks in initialBatch.exams is rejected by courseService.createCourse
  threw = false;
  try {
    await courseService.createCourse({
      courseName: "Course With Invalid Exam",
      price: 100,
      durationWeeks: 4,
      currencyCode: "GBP",
      initialBatch: {
        batchName: "B1",
        exams: [{
          title: "Exam 1",
          startAt: "2026-11-01T09:00:00Z",
          endAt: "2026-11-01T11:00:00Z",
          // missing totalMarks and passMarks
        }],
      },
    }, 1);
  } catch (err) {
    threw = true;
    assert.match(err.message, /totalMarks is required/);
  }
  assert.strictEqual(threw, true, "Course service must reject initialBatch exam missing totalMarks");

  // G. Course transaction still rolls back if exam validation/creation fails
  // Simulate Prisma transaction: if tx.exam.create throws, the transaction rolls back cleanly
  let rolledBack = false;
  const origTransaction = prisma.$transaction;
  prisma.$transaction = async (fn) => {
    const mockTx = {
      course: { create: async () => ({ courseId: 999 }) },
      courseDeliveryOption: { createMany: async () => {} },
      coursePaymentOption: { createMany: async () => {} },
      batch: { create: async () => ({ batchId: 888 }) },
      courseSession: { createMany: async () => {} },
      exam: {
        create: async () => {
          // Exam creation fails
          const err = new Error("Exam creation failed: passMarks cannot exceed totalMarks");
          throw err;
        },
      },
    };
    try {
      return await fn(mockTx);
    } catch (err) {
      rolledBack = true;
      throw err;
    }
  };

  threw = false;
  try {
    await courseRepo.createCourseWithRelations(
      { courseName: "Rollback Test", price: 200, durationWeeks: 4, currencyCode: "GBP" },
      [],
      [],
      { batchName: "Batch Rollback" },
      [],
      [{
        title: "Failing Exam",
        examType: "MOCK",
        startAt: new Date("2026-11-01T09:00:00Z"),
        endAt: new Date("2026-11-01T11:00:00Z"),
        totalMarks: 50,
        passMarks: 100,
        durationMins: 120,
        status: "DRAFT",
        createdBy: 1,
      }]
    );
  } catch (err) {
    threw = true;
    assert.match(err.message, /Exam creation failed/);
  }

  assert.strictEqual(threw, true, "Repository must propagate exam creation error");
  assert.strictEqual(rolledBack, true, "Atomic transaction must roll back when exam creation fails");

  // Restore mocks
  batchRepo.getBatchById = origGetBatch;
  examRepo.createExam = origCreateExam;
  prisma.$transaction = origTransaction;

  console.log("✓ Test 10 passed: Exam marks validation, derived duration, status assignment, and transaction rollback verified");
}

// ============================================================================
// RUN ALL TESTS
// ============================================================================
async function runAllTests() {
  try {
    console.log("==================================================");
    console.log("RUNNING COURSE MANAGEMENT SENIOR HARDENING TESTS");
    console.log("==================================================");
    await testCourseValidation();
    await testDuplicateScheduleGeneration();
    await testFirstReschedule();
    await testSecondReschedulePreservingOriginalTimestamp();
    await testHttpsLiveUrlValidation();
    await testAsiaColomboScheduling();
    await testEuropeLondonDstScheduling();
    await testExamCreatedByBehavior();
    await testExtensionFallbackGuardProtection();
    await testExamMarksDurationStatusAndRollback();
    console.log("==================================================");
    console.log("ALL 10 HARDENING TEST SUITES PASSED CLEANLY! 🎉");
    console.log("==================================================");
  } catch (err) {
    console.error("\nTEST SUITE FAILED WITH ERROR:", err);
    process.exit(1);
  }
}

runAllTests();
