const prisma = require("../config/db");
const batchRepository = require("../repositories/batch.repository");
const coursePriceService = require("./coursePrice.service");
const { normalizeTeam, DEFAULT_STUDENT_TEAM } = require("../config/studentTeams");
const { parseWhatsappGroupUrl } = require("../utils/whatsappGroupUrl");
const groupInviteService = require("./groupInvite.service");

const ALLOWED_ACCESS_STATUSES = ["OPEN", "CLOSED"];
const ALLOWED_BATCH_STATUSES = ["ACTIVE", "INACTIVE", "COMPLETED"];
const ALLOWED_BATCH_TYPES = ["CORE_THEORY", "RAPID_REVISION"];

/**
 * Validate and create a new batch (LMS-BATCH-01)
 * @param {object} inputData
 * @returns {Promise<object>}
 */
/**
 * A batch's schedule: the label students choose ("Weekends") and when it meets.
 * Empty values clear it. Returns only the fields that were sent.
 */
function parseSchedule(input = {}) {
  const out = {};
  const clean = (value, label, max) => {
    if (value === null || value === undefined) return null;
    if (typeof value !== "string") {
      const error = new Error(`${label} must be text`);
      error.statusCode = 400;
      throw error;
    }
    const text = value.replace(/\s+/g, " ").trim();
    if (text.length > max) {
      const error = new Error(`${label} must be at most ${max} characters`);
      error.statusCode = 400;
      throw error;
    }
    return text || null;
  };
  if (input.scheduleLabel !== undefined) out.scheduleLabel = clean(input.scheduleLabel, "Schedule name", 60);
  if (input.scheduleDetails !== undefined) out.scheduleDetails = clean(input.scheduleDetails, "Schedule times", 300);
  return out;
}

async function createBatch(inputData) {
  if (!inputData || typeof inputData !== "object" || Array.isArray(inputData)) {
    const error = new Error("Request body is required");
    error.statusCode = 400;
    throw error;
  }

  const {
    courseId,
    batchName,
    batchType,
    startDate,
    endDate,
    capacity,
    accessStatus,
    status,
    whatsappGroupUrl,
    batchId,
    createdAt,
  } = inputData;

  // 1. Reject client-supplied generated fields
  if (batchId !== undefined || createdAt !== undefined) {
    const error = new Error("System-generated fields (batchId, createdAt) cannot be supplied");
    error.statusCode = 400;
    throw error;
  }

  // 2. Validate courseId
  if (
    courseId === undefined ||
    courseId === null ||
    courseId === "" ||
    !Number.isInteger(Number(courseId)) ||
    Number(courseId) <= 0
  ) {
    const error = new Error("Course ID is required and must be a positive integer");
    error.statusCode = 400;
    throw error;
  }
  const numericCourseId = Number(courseId);

  // 3. Validate batchName
  if (
    batchName === undefined ||
    batchName === null ||
    typeof batchName !== "string" ||
    batchName.trim().length === 0
  ) {
    const error = new Error("Batch name is required and cannot be empty");
    error.statusCode = 400;
    throw error;
  }
  const normalizedBatchName = batchName.trim();

  // 4. Validate batchType
  if (
    batchType === undefined ||
    batchType === null ||
    typeof batchType !== "string" ||
    batchType.trim().length === 0
  ) {
    const error = new Error("batchType must be CORE_THEORY or RAPID_REVISION");
    error.statusCode = 400;
    throw error;
  }
  const upperBatchType = batchType.trim().toUpperCase();
  if (!ALLOWED_BATCH_TYPES.includes(upperBatchType)) {
    const error = new Error("batchType must be CORE_THEORY or RAPID_REVISION");
    error.statusCode = 400;
    throw error;
  }
  const normalizedBatchType = upperBatchType;

  // 5. Validate startDate
  let normalizedStartDate = null;
  if (startDate !== undefined && startDate !== null && startDate !== "") {
    const parsedStart = new Date(startDate);
    if (isNaN(parsedStart.getTime())) {
      const error = new Error("Start date must be a valid date");
      error.statusCode = 400;
      throw error;
    }
    normalizedStartDate = parsedStart;
  }

  // 6. Validate endDate
  let normalizedEndDate = null;
  if (endDate !== undefined && endDate !== null && endDate !== "") {
    const parsedEnd = new Date(endDate);
    if (isNaN(parsedEnd.getTime())) {
      const error = new Error("End date must be a valid date");
      error.statusCode = 400;
      throw error;
    }
    normalizedEndDate = parsedEnd;
  }

  // 7. Validate temporal constraints (present or future dates; no past dates)
  const now = new Date();
  const startOfTodayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
  const startOfTodayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const earliestAllowedDate = new Date(Math.min(startOfTodayUtc.getTime(), startOfTodayLocal.getTime()));

  if (normalizedStartDate && normalizedStartDate < earliestAllowedDate) {
    const error = new Error("Start date cannot be in the past");
    error.statusCode = 400;
    throw error;
  }

  if (normalizedEndDate && normalizedEndDate < earliestAllowedDate) {
    const error = new Error("End date cannot be in the past");
    error.statusCode = 400;
    throw error;
  }

  // 8. Validate date relationship (endDate must be strictly after startDate)
  if (normalizedStartDate && normalizedEndDate) {
    const startDay = normalizedStartDate.toISOString().slice(0, 10);
    const endDay = normalizedEndDate.toISOString().slice(0, 10);

    if (endDay === startDay || normalizedEndDate.getTime() === normalizedStartDate.getTime()) {
      const error = new Error("End date cannot be the same as start date");
      error.statusCode = 400;
      throw error;
    }

    if (normalizedEndDate < normalizedStartDate) {
      const error = new Error("End date cannot be earlier than start date");
      error.statusCode = 400;
      throw error;
    }
  }

  // 7. Validate capacity
  if (
    capacity === undefined ||
    capacity === null ||
    capacity === "" ||
    !Number.isInteger(Number(capacity)) ||
    Number(capacity) <= 0
  ) {
    const error = new Error("Capacity is required and must be a positive integer (at least 1)");
    error.statusCode = 400;
    throw error;
  }
  const normalizedCapacity = Number(capacity);

  // 8. Validate & Normalize accessStatus
  let normalizedAccessStatus = "OPEN";
  if (accessStatus !== undefined && accessStatus !== null && accessStatus !== "") {
    if (typeof accessStatus !== "string") {
      const error = new Error(`Invalid access status. Allowed values are: ${ALLOWED_ACCESS_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    const upperAccess = accessStatus.trim().toUpperCase();
    if (!ALLOWED_ACCESS_STATUSES.includes(upperAccess)) {
      const error = new Error(`Invalid access status. Allowed values are: ${ALLOWED_ACCESS_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    normalizedAccessStatus = upperAccess;
  }

  // 9. Validate & Normalize status
  let normalizedStatus = "ACTIVE";
  if (status !== undefined && status !== null && status !== "") {
    if (typeof status !== "string") {
      const error = new Error(`Invalid batch status. Allowed values are: ${ALLOWED_BATCH_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    const upperStatus = status.trim().toUpperCase();
    if (!ALLOWED_BATCH_STATUSES.includes(upperStatus)) {
      const error = new Error(`Invalid batch status. Allowed values are: ${ALLOWED_BATCH_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    normalizedStatus = upperStatus;
  }

  // 10. Verify referenced Course exists
  const referencedCourse = await batchRepository.getCourseById(numericCourseId);
  if (!referencedCourse) {
    const error = new Error("Referenced course not found");
    error.statusCode = 404;
    throw error;
  }

  // 11. Create batch via repository
  const batchPayload = {
    courseId: numericCourseId,
    batchName: normalizedBatchName,
    batchType: normalizedBatchType,
    startDate: normalizedStartDate,
    endDate: normalizedEndDate,
    capacity: normalizedCapacity,
    accessStatus: normalizedAccessStatus,
    status: normalizedStatus,
    whatsappGroupUrl: parseWhatsappGroupUrl(whatsappGroupUrl),
    ...parseSchedule(inputData),
  };

  return await batchRepository.createBatch(batchPayload);
}

/**
 * Retrieve and filter batches (LMS-BATCH-02)
 * @param {object} queryParams
 * @returns {Promise<Array<object>>}
 */
async function getBatches(queryParams = {}) {
  const {
    search,
    courseId,
    batchType,
    status,
    accessStatus,
    minCapacity,
    maxCapacity,
    startDateFrom,
    startDateTo,
    sortBy = "createdAt",
    sortOrder = "desc",
  } = queryParams;

  const where = {};

  // 1. Search by batchName (case-insensitive)
  if (search !== undefined && search !== null && typeof search === "string") {
    const trimmedSearch = search.trim();
    if (trimmedSearch.length > 0) {
      where.batchName = { contains: trimmedSearch, mode: "insensitive" };
    }
  }

  // 2. Filter by courseId
  if (courseId !== undefined && courseId !== null && courseId !== "") {
    if (!Number.isInteger(Number(courseId)) || Number(courseId) <= 0) {
      const error = new Error("Course ID filter must be a positive integer");
      error.statusCode = 400;
      throw error;
    }
    where.courseId = Number(courseId);
  }

  // 3. Filter by batchType
  if (batchType !== undefined && batchType !== null && batchType !== "") {
    if (typeof batchType !== "string") {
      const error = new Error(`Invalid batchType. Allowed values are: ${ALLOWED_BATCH_TYPES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    const upperBatchType = batchType.trim().toUpperCase();
    if (!ALLOWED_BATCH_TYPES.includes(upperBatchType)) {
      const error = new Error(`Invalid batchType. Allowed values are: ${ALLOWED_BATCH_TYPES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    where.batchType = upperBatchType;
  }

  // 4. Filter by status
  if (status !== undefined && status !== null && status !== "") {
    if (typeof status !== "string") {
      const error = new Error(`Invalid batch status. Allowed values are: ${ALLOWED_BATCH_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    const upperStatus = status.trim().toUpperCase();
    if (!ALLOWED_BATCH_STATUSES.includes(upperStatus)) {
      const error = new Error(`Invalid batch status. Allowed values are: ${ALLOWED_BATCH_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    where.status = upperStatus;
  }

  // 5. Filter by accessStatus
  if (accessStatus !== undefined && accessStatus !== null && accessStatus !== "") {
    if (typeof accessStatus !== "string") {
      const error = new Error(`Invalid access status. Allowed values are: ${ALLOWED_ACCESS_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    const upperAccess = accessStatus.trim().toUpperCase();
    if (!ALLOWED_ACCESS_STATUSES.includes(upperAccess)) {
      const error = new Error(`Invalid access status. Allowed values are: ${ALLOWED_ACCESS_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    where.accessStatus = upperAccess;
  }

  // 6. Filter by capacity range (minCapacity / maxCapacity)
  let numMinCapacity;
  let numMaxCapacity;

  if (minCapacity !== undefined && minCapacity !== null && minCapacity !== "") {
    numMinCapacity = Number(minCapacity);
    if (!Number.isInteger(numMinCapacity) || numMinCapacity < 1) {
      const error = new Error("minCapacity must be a positive integer (at least 1)");
      error.statusCode = 400;
      throw error;
    }
  }

  if (maxCapacity !== undefined && maxCapacity !== null && maxCapacity !== "") {
    numMaxCapacity = Number(maxCapacity);
    if (!Number.isInteger(numMaxCapacity) || numMaxCapacity < 1) {
      const error = new Error("maxCapacity must be a positive integer (at least 1)");
      error.statusCode = 400;
      throw error;
    }
  }

  if (numMinCapacity !== undefined && numMaxCapacity !== undefined && numMinCapacity > numMaxCapacity) {
    const error = new Error("minCapacity cannot be greater than maxCapacity");
    error.statusCode = 400;
    throw error;
  }

  if (numMinCapacity !== undefined || numMaxCapacity !== undefined) {
    where.capacity = {};
    if (numMinCapacity !== undefined) where.capacity.gte = numMinCapacity;
    if (numMaxCapacity !== undefined) where.capacity.lte = numMaxCapacity;
  }

  // 7. Filter by startDate range (startDateFrom / startDateTo)
  let parsedStartDateFrom;
  let parsedStartDateTo;

  if (startDateFrom !== undefined && startDateFrom !== null && startDateFrom !== "") {
    parsedStartDateFrom = new Date(startDateFrom);
    if (isNaN(parsedStartDateFrom.getTime())) {
      const error = new Error("startDateFrom must be a valid date");
      error.statusCode = 400;
      throw error;
    }
  }

  if (startDateTo !== undefined && startDateTo !== null && startDateTo !== "") {
    parsedStartDateTo = new Date(startDateTo);
    if (isNaN(parsedStartDateTo.getTime())) {
      const error = new Error("startDateTo must be a valid date");
      error.statusCode = 400;
      throw error;
    }
  }

  if (parsedStartDateFrom && parsedStartDateTo && parsedStartDateFrom > parsedStartDateTo) {
    const error = new Error("startDateFrom cannot be later than startDateTo");
    error.statusCode = 400;
    throw error;
  }

  if (parsedStartDateFrom || parsedStartDateTo) {
    where.startDate = {};
    if (parsedStartDateFrom) where.startDate.gte = parsedStartDateFrom;
    if (parsedStartDateTo) where.startDate.lte = parsedStartDateTo;
  }

  // 8. Sorting validation
  const ALLOWED_SORT_FIELDS = ["createdAt", "batchName", "startDate", "endDate", "capacity", "courseId"];
  const ALLOWED_SORT_ORDERS = ["asc", "desc"];

  if (!ALLOWED_SORT_FIELDS.includes(sortBy)) {
    const error = new Error(`Invalid sortBy field. Allowed fields are: ${ALLOWED_SORT_FIELDS.join(", ")}`);
    error.statusCode = 400;
    throw error;
  }

  const normalizedSortOrder = typeof sortOrder === "string" ? sortOrder.trim().toLowerCase() : "desc";
  if (!ALLOWED_SORT_ORDERS.includes(normalizedSortOrder)) {
    const error = new Error(`Invalid sortOrder. Allowed values are: ${ALLOWED_SORT_ORDERS.join(", ")}`);
    error.statusCode = 400;
    throw error;
  }

  const orderBy = {
    [sortBy]: normalizedSortOrder,
  };

  return await batchRepository.getBatches({ where, orderBy });
}

/**
 * Retrieve single batch by ID (LMS-BATCH-02)
 * @param {string|number} batchIdParam
 * @returns {Promise<object>}
 */
async function getBatchById(batchIdParam) {
  if (
    batchIdParam === undefined ||
    batchIdParam === null ||
    batchIdParam === "" ||
    !Number.isInteger(Number(batchIdParam)) ||
    Number(batchIdParam) <= 0
  ) {
    const error = new Error("Invalid batch ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const numericBatchId = Number(batchIdParam);
  const batch = await batchRepository.getBatchById(numericBatchId);

  if (!batch) {
    const error = new Error("Batch not found");
    error.statusCode = 404;
    throw error;
  }

  return batch;
}

const ALLOWED_ENROLLMENT_ACCESS_STATUSES = ["OPEN", "CLOSED"];
const ALLOWED_ENROLLMENT_STATUSES = ["ACTIVE", "SUSPENDED", "COMPLETED"];

/**
 * Assign a student to a batch (LMS-BATCH-03)
 * @param {string|number} batchIdParam
 * @param {object} inputData
 * @returns {Promise<object>}
 */
async function assignStudentToBatch(batchIdParam, inputData) {
  // 1. Validate batchIdParam
  if (
    batchIdParam === undefined ||
    batchIdParam === null ||
    batchIdParam === "" ||
    !Number.isInteger(Number(batchIdParam)) ||
    Number(batchIdParam) <= 0
  ) {
    const error = new Error("Invalid batch ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }
  const numericBatchId = Number(batchIdParam);

  // 2. Validate inputData
  if (!inputData || typeof inputData !== "object" || Array.isArray(inputData)) {
    const error = new Error("Request body is required");
    error.statusCode = 400;
    throw error;
  }

  const { studentId, studentCode, accessStatus, status, team } = inputData;
  // The student's team in this batch; left unset it takes the database default
  const normalizedTeam = team === undefined || team === null || team === "" ? undefined : normalizeTeam(team);

  // 3. Validate the student reference. Admins know students by their student code (e.g. STU-2026-0001),
  // so that is what the assign form sends; the internal numeric studentId is still accepted.
  const hasStudentCode = studentCode !== undefined && studentCode !== null && studentCode !== "";
  let numericStudentId = null;
  let normalizedStudentCode = null;
  if (hasStudentCode) {
    if (typeof studentCode !== "string" || studentCode.trim() === "") {
      const error = new Error("Student ID must be text such as STU-2026-0001");
      error.statusCode = 400;
      throw error;
    }
    normalizedStudentCode = studentCode.trim();
  } else if (
    studentId === undefined ||
    studentId === null ||
    studentId === "" ||
    !Number.isInteger(Number(studentId)) ||
    Number(studentId) <= 0
  ) {
    const error = new Error("Student ID is required");
    error.statusCode = 400;
    throw error;
  } else {
    numericStudentId = Number(studentId);
  }

  // 4. Validate accessStatus
  let normalizedAccessStatus = "OPEN";
  if (accessStatus !== undefined && accessStatus !== null && accessStatus !== "") {
    if (typeof accessStatus !== "string") {
      const error = new Error(`Invalid access status. Allowed values are: ${ALLOWED_ENROLLMENT_ACCESS_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    const upperAccess = accessStatus.trim().toUpperCase();
    if (!ALLOWED_ENROLLMENT_ACCESS_STATUSES.includes(upperAccess)) {
      const error = new Error(`Invalid access status. Allowed values are: ${ALLOWED_ENROLLMENT_ACCESS_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    normalizedAccessStatus = upperAccess;
  }

  // 5. Validate status
  let normalizedStatus = "ACTIVE";
  if (status !== undefined && status !== null && status !== "") {
    if (typeof status !== "string") {
      const error = new Error(`Invalid enrollment status. Allowed values are: ${ALLOWED_ENROLLMENT_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    const upperStatus = status.trim().toUpperCase();
    if (!ALLOWED_ENROLLMENT_STATUSES.includes(upperStatus)) {
      const error = new Error(`Invalid enrollment status. Allowed values are: ${ALLOWED_ENROLLMENT_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    normalizedStatus = upperStatus;
  }

  // 6. Verify Batch exists
  const batch = await batchRepository.getBatchById(numericBatchId);
  if (!batch) {
    const error = new Error("Batch not found");
    error.statusCode = 404;
    throw error;
  }

  // 7. Verify Student exists and associated user has STUDENT role
  const student = normalizedStudentCode
    ? await batchRepository.getStudentByCode(normalizedStudentCode)
    : await batchRepository.getStudentById(numericStudentId);
  if (!student) {
    const error = new Error("Student not found");
    error.statusCode = 404;
    throw error;
  }
  numericStudentId = student.studentId;

  if (!student.user || student.user.role !== "STUDENT") {
    const error = new Error("Selected user is not a student");
    error.statusCode = 400;
    throw error;
  }

  // 8. Prevent duplicate assignment to the same batch
  const existingEnrollment = await batchRepository.getBatchEnrollment(numericStudentId, numericBatchId);
  if (existingEnrollment) {
    const error = new Error("Student is already assigned to this batch");
    error.statusCode = 409;
    throw error;
  }

  // 9. Enforce Batch capacity
  const activeEnrollmentCount = await batchRepository.countBatchActiveEnrollments(numericBatchId);
  if (activeEnrollmentCount >= batch.capacity) {
    const error = new Error("Batch capacity has been reached");
    error.statusCode = 409;
    throw error;
  }

  // 10. Price snapshot for the student's team (main price, or the offer price while one runs)
  const { fields: priceSnapshot } = await coursePriceService.quoteForEnrollment({
    courseId: batch.courseId,
    team: normalizedTeam || DEFAULT_STUDENT_TEAM,
  });

  // 11. Create Enrollment record
  const enrollment = await batchRepository.createEnrollment({
    studentId: numericStudentId,
    batchId: numericBatchId,
    accessStatus: normalizedAccessStatus,
    status: normalizedStatus,
    ...(normalizedTeam && { team: normalizedTeam }),
    ...priceSnapshot,
  });

  // A student added to a batch that has a WhatsApp group is invited to it straight away
  if (batch.whatsappGroupUrl && student.user.email) {
    groupInviteService
      .sendInvites([{ email: student.user.email, fullName: student.user.fullName }], {
        groupLabel: `${batch.course?.courseName ? batch.course.courseName + " - " : ""}${batch.batchName}`,
        whatsappUrl: batch.whatsappGroupUrl,
      })
      .catch((err) => console.error("[batch] WhatsApp group invite failed:", err.message));
  }

  return enrollment;
}

/**
 * Set or clear the WhatsApp group link of a batch
 * @param {string|number} batchIdParam
 * @param {object} inputData
 * @returns {Promise<object>}
 */
async function updateBatchGroupLink(batchIdParam, inputData) {
  const batch = await getBatchById(batchIdParam);
  if (!inputData || inputData.whatsappGroupUrl === undefined) {
    const error = new Error("whatsappGroupUrl is required (send an empty value to remove the link)");
    error.statusCode = 400;
    throw error;
  }
  return await batchRepository.updateBatch(batch.batchId, {
    whatsappGroupUrl: parseWhatsappGroupUrl(inputData.whatsappGroupUrl),
  });
}

/**
 * Edit a batch after it was created. Only the fields sent are changed; the course can change
 * only while the batch has no students (their payments and prices belong to the course).
 * @param {string|number} batchIdParam
 * @param {object} inputData { courseId?, batchName?, batchType?, startDate?, endDate?, capacity?, accessStatus?, status?, whatsappGroupUrl? }
 * @returns {Promise<object>}
 */
async function updateBatchDetails(batchIdParam, inputData = {}) {
  const batch = await getBatchById(batchIdParam);
  const fail = (message) => {
    const error = new Error(message);
    error.statusCode = 400;
    throw error;
  };
  if (!inputData || typeof inputData !== "object") fail("Request body is required");
  const data = {};
  if (inputData.courseId !== undefined && inputData.courseId !== null && inputData.courseId !== "" && Number(inputData.courseId) !== batch.courseId) {
    const courseId = Number(inputData.courseId);
    if (!Number.isInteger(courseId) || courseId <= 0) fail("Invalid course");
    // Students, payments and prices belong to the course, so only an empty batch can change course
    const enrolled = await prisma.enrollment.count({ where: { batchId: batch.batchId } });
    if (enrolled > 0) fail("The course can only be changed while the batch has no students. Move its students first.");
    const course = await batchRepository.getCourseById(courseId);
    if (!course) fail("Course not found");
    data.courseId = courseId;
  }
  if (inputData.batchName !== undefined) {
    if (typeof inputData.batchName !== "string" || !inputData.batchName.trim()) fail("Batch name is required and cannot be empty");
    data.batchName = inputData.batchName.trim().slice(0, 150);
  }
  if (inputData.batchType !== undefined) {
    const type = String(inputData.batchType || "").trim().toUpperCase();
    if (!ALLOWED_BATCH_TYPES.includes(type)) fail("batchType must be CORE_THEORY or RAPID_REVISION");
    data.batchType = type;
  }
  const parseDate = (value, label) => {
    if (value === null || value === "") return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) fail(`${label} must be a valid date`);
    return date;
  };
  if (inputData.startDate !== undefined) data.startDate = parseDate(inputData.startDate, "Start date");
  if (inputData.endDate !== undefined) data.endDate = parseDate(inputData.endDate, "End date");
  // A running batch may keep a start date in the past; only the order of the two dates is checked
  const start = data.startDate !== undefined ? data.startDate : batch.startDate;
  const end = data.endDate !== undefined ? data.endDate : batch.endDate;
  if (start && end && new Date(end).getTime() <= new Date(start).getTime()) fail("End date must be after the start date");

  if (inputData.capacity !== undefined) {
    const capacity = Number(inputData.capacity);
    if (!Number.isInteger(capacity) || capacity <= 0) fail("Capacity must be a positive whole number");
    const enrolled = await prisma.enrollment.count({ where: { batchId: batch.batchId, status: { in: ["ACTIVE", "COMPLETED"] } } });
    if (capacity < enrolled) fail(`Capacity cannot be below the ${enrolled} students already enrolled`);
    data.capacity = capacity;
  }
  if (inputData.accessStatus !== undefined) {
    const access = String(inputData.accessStatus || "").trim().toUpperCase();
    if (!ALLOWED_ACCESS_STATUSES.includes(access)) fail(`Invalid access status. Allowed values are: ${ALLOWED_ACCESS_STATUSES.join(", ")}`);
    data.accessStatus = access;
  }
  if (inputData.status !== undefined) {
    const status = String(inputData.status || "").trim().toUpperCase();
    if (!ALLOWED_BATCH_STATUSES.includes(status)) fail(`Invalid batch status. Allowed values are: ${ALLOWED_BATCH_STATUSES.join(", ")}`);
    data.status = status;
  }
  if (inputData.whatsappGroupUrl !== undefined) data.whatsappGroupUrl = parseWhatsappGroupUrl(inputData.whatsappGroupUrl);
  Object.assign(data, parseSchedule(inputData));

  if (Object.keys(data).length === 0) fail("Nothing to update");
  await batchRepository.updateBatch(batch.batchId, data);
  return await getBatchById(batch.batchId);
}

/**
 * Email the batch's WhatsApp group link to every student registered in it
 * @param {string|number} batchIdParam
 * @returns {Promise<{total: number, sent: number, failed: number}>}
 */
async function sendBatchGroupLink(batchIdParam) {
  const batch = await getBatchById(batchIdParam);
  if (!batch.whatsappGroupUrl) {
    const error = new Error("This batch has no WhatsApp group link yet");
    error.statusCode = 409;
    throw error;
  }
  const contacts = await batchRepository.listBatchContacts(batch.batchId);
  return groupInviteService.sendInvites(contacts, {
    groupLabel: `${batch.course?.courseName ? batch.course.courseName + " - " : ""}${batch.batchName}`,
    whatsappUrl: batch.whatsappGroupUrl,
  });
}

/**
 * Delete a batch (LMS-BATCH-04)
 * @param {string|number} batchIdParam
 * @returns {Promise<object>}
 */
async function deleteBatch(batchIdParam) {
  // 1. Validate batchIdParam
  if (
    batchIdParam === undefined ||
    batchIdParam === null ||
    batchIdParam === "" ||
    !Number.isInteger(Number(batchIdParam)) ||
    Number(batchIdParam) <= 0
  ) {
    const error = new Error("Invalid batch ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }
  const numericBatchId = Number(batchIdParam);

  // 2. Check batch existence and dependent records
  const batchWithCounts = await batchRepository.getBatchWithDependencyCounts(numericBatchId);
  if (!batchWithCounts) {
    const error = new Error("Batch not found");
    error.statusCode = 404;
    throw error;
  }

  // 3. Relational integrity check
  const { _count } = batchWithCounts;
  const dependencies = [];
  if (_count.enrollments > 0) dependencies.push(`${_count.enrollments} enrollment(s)`);
  if (_count.lectureMaterials > 0) dependencies.push(`${_count.lectureMaterials} lecture material(s)`);
  if (_count.exams > 0) dependencies.push(`${_count.exams} exam(s)`);
  if (_count.assignments > 0) dependencies.push(`${_count.assignments} assignment(s)`);
  if (_count.attendanceSessions > 0) dependencies.push(`${_count.attendanceSessions} attendance session(s)`);
  if (_count.lecturerAssignments > 0) dependencies.push(`${_count.lecturerAssignments} lecturer assignment(s)`);

  if (dependencies.length > 0) {
    const error = new Error(
      `Cannot delete batch: dependent records exist (${dependencies.join(", ")}). Please remove or reassign them first.`
    );
    error.statusCode = 409;
    throw error;
  }

  // 4. Perform database deletion
  return await batchRepository.deleteBatch(numericBatchId);
}

/** 400/404/409 errors with a status code the controller passes on */
function httpError(status, message) {
  const error = new Error(message);
  error.statusCode = status;
  return error;
}

function positiveId(value, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw httpError(400, `Invalid ${label}`);
  return n;
}

/**
 * The students in a batch, newest first, with what the admin needs to manage them
 * GET /api/batches/:batchId/students
 */
async function listBatchStudents(batchIdParam) {
  const batch = await getBatchById(batchIdParam);
  const rows = await prisma.enrollment.findMany({
    where: { batchId: batch.batchId },
    orderBy: [{ enrolledAt: "desc" }, { enrollmentId: "desc" }],
    select: {
      enrollmentId: true,
      enrolledAt: true,
      status: true,
      accessStatus: true,
      team: true,
      student: {
        select: {
          studentId: true,
          studentCode: true,
          user: { select: { fullName: true, email: true, phone: true, status: true } },
        },
      },
      _count: { select: { payments: true, paymentInstallments: true } },
    },
  });
  return rows.map((r) => ({
    enrollmentId: r.enrollmentId,
    enrolledAt: r.enrolledAt,
    status: r.status,
    accessStatus: r.accessStatus,
    team: r.team,
    studentId: r.student.studentId,
    studentCode: r.student.studentCode,
    fullName: r.student.user.fullName,
    email: r.student.user.email,
    phone: r.student.user.phone,
    accountStatus: r.student.user.status,
    hasPayments: r._count.payments + r._count.paymentInstallments > 0,
  }));
}

async function enrollmentInBatch(batchId, enrollmentIdParam) {
  const enrollmentId = positiveId(enrollmentIdParam, "enrollment ID");
  const enrollment = await prisma.enrollment.findUnique({
    where: { enrollmentId },
    include: { _count: { select: { payments: true, paymentInstallments: true } } },
  });
  if (!enrollment || enrollment.batchId !== batchId) throw httpError(404, "This student is not in this batch");
  return enrollment;
}

/**
 * Change a student's place in a batch: status, access, team, or move them to another batch of
 * the same course (their payments and installments go with them).
 * PATCH /api/batches/:batchId/students/:enrollmentId { status?, accessStatus?, team?, targetBatchId? }
 */
async function updateBatchStudent(batchIdParam, enrollmentIdParam, inputData = {}) {
  const batch = await getBatchById(batchIdParam);
  const enrollment = await enrollmentInBatch(batch.batchId, enrollmentIdParam);
  if (!inputData || typeof inputData !== "object") throw httpError(400, "Request body is required");

  const data = {};
  if (inputData.status !== undefined) {
    const status = String(inputData.status || "").trim().toUpperCase();
    if (!ALLOWED_ENROLLMENT_STATUSES.includes(status)) {
      throw httpError(400, `Invalid enrollment status. Allowed values are: ${ALLOWED_ENROLLMENT_STATUSES.join(", ")}`);
    }
    data.status = status;
  }
  if (inputData.accessStatus !== undefined) {
    const access = String(inputData.accessStatus || "").trim().toUpperCase();
    if (!ALLOWED_ENROLLMENT_ACCESS_STATUSES.includes(access)) {
      throw httpError(400, `Invalid access status. Allowed values are: ${ALLOWED_ENROLLMENT_ACCESS_STATUSES.join(", ")}`);
    }
    data.accessStatus = access;
  }
  if (inputData.team !== undefined && inputData.team !== null && inputData.team !== "") {
    data.team = normalizeTeam(inputData.team);
  }

  let target = null;
  if (inputData.targetBatchId !== undefined && inputData.targetBatchId !== null && inputData.targetBatchId !== "") {
    const targetBatchId = positiveId(inputData.targetBatchId, "target batch");
    if (targetBatchId !== batch.batchId) {
      target = await batchRepository.getBatchById(targetBatchId);
      if (!target) throw httpError(404, "The batch to move to was not found");
      if (target.courseId !== batch.courseId) throw httpError(400, "A student can only be moved to a batch of the same course");
      if (await batchRepository.getBatchEnrollment(enrollment.studentId, targetBatchId)) {
        throw httpError(409, `The student is already in ${target.batchName}`);
      }
      const occupied = await batchRepository.countBatchActiveEnrollments(targetBatchId);
      if (occupied >= target.capacity) throw httpError(409, `${target.batchName} is full (${target.capacity} students)`);
      data.batchId = targetBatchId;
    }
  }

  if (Object.keys(data).length === 0) throw httpError(400, "Nothing to update");
  const updated = await prisma.enrollment.update({ where: { enrollmentId: enrollment.enrollmentId }, data });

  // Moved into a batch with a WhatsApp group: invite them to that group
  if (target?.whatsappGroupUrl) {
    const student = await batchRepository.getStudentById(enrollment.studentId);
    if (student?.user?.email) {
      groupInviteService
        .sendInvites([{ email: student.user.email, fullName: student.user.fullName }], {
          groupLabel: `${target.course?.courseName ? target.course.courseName + " - " : ""}${target.batchName}`,
          whatsappUrl: target.whatsappGroupUrl,
        })
        .catch((err) => console.error("[batch] WhatsApp group invite failed:", err.message));
    }
  }
  return updated;
}

/**
 * Take a student out of a batch. Only when they have no payments or installments in it, because
 * removing the enrolment would delete those records; such a student can be suspended or moved instead.
 * DELETE /api/batches/:batchId/students/:enrollmentId
 */
async function removeBatchStudent(batchIdParam, enrollmentIdParam) {
  const batch = await getBatchById(batchIdParam);
  const enrollment = await enrollmentInBatch(batch.batchId, enrollmentIdParam);
  if (enrollment._count.payments + enrollment._count.paymentInstallments > 0) {
    throw httpError(
      409,
      "This student has payments in this batch, so they cannot be removed. Move them to another batch or set them to Suspended instead."
    );
  }
  await prisma.courseRegistration.updateMany({ where: { enrollmentId: enrollment.enrollmentId }, data: { enrollmentId: null } });
  await prisma.enrollment.delete({ where: { enrollmentId: enrollment.enrollmentId } });
  return { enrollmentId: enrollment.enrollmentId };
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/**
 * The next batch name for a course: <course reference>-<start month>-B<nn>, e.g. PF-JAN-B01.
 * The month comes from the start date (or this month); the number counts that course's batches
 * already named for that month. Null when the course has no reference.
 */
async function suggestBatchName(query = {}) {
  const prisma = require("../config/db");
  const courseId = Number(query.courseId);
  if (!Number.isInteger(courseId) || courseId <= 0) {
    const error = new Error("Choose a course");
    error.statusCode = 400;
    throw error;
  }
  const course = await prisma.course.findUnique({ where: { courseId }, select: { courseCode: true } });
  if (!course) {
    const error = new Error("Course not found");
    error.statusCode = 404;
    throw error;
  }
  if (!course.courseCode) return { batchName: null, reason: "This course has no reference yet. Add one on the course form." };
  const start = query.startDate ? new Date(String(query.startDate)) : new Date();
  const month = MONTHS[(Number.isNaN(start.getTime()) ? new Date() : start).getMonth()];
  const prefix = `${course.courseCode}-${month}-B`;
  const existing = await prisma.batch.findMany({
    where: { courseId, batchName: { startsWith: prefix } },
    select: { batchName: true },
  });
  const highest = existing.reduce((max, b) => Math.max(max, Number(b.batchName.slice(prefix.length)) || 0), 0);
  return { batchName: `${prefix}${String(highest + 1).padStart(2, "0")}` };
}

module.exports = {
  suggestBatchName,
  createBatch,
  getBatches,
  getBatchById,
  assignStudentToBatch,
  updateBatchGroupLink,
  updateBatchDetails,
  sendBatchGroupLink,
  deleteBatch,
  listBatchStudents,
  updateBatchStudent,
  removeBatchStudent,
  ALLOWED_ACCESS_STATUSES,
  ALLOWED_BATCH_STATUSES,
  ALLOWED_BATCH_TYPES,
  ALLOWED_ENROLLMENT_ACCESS_STATUSES,
  ALLOWED_ENROLLMENT_STATUSES,
};
