
const courseRepository = require("../repositories/course.repository");
const courseNotificationService = require("./courseNotification.service");
const { parseOfferInput } = require("./courseOffer.service");

const ALLOWED_COURSE_STATUSES = ["ACTIVE", "INACTIVE", "DRAFT"];
const ALLOWED_COURSE_CATEGORIES = ["AFTER_OL", "AFTER_AL", "PROFESSIONAL", "UNDERGRADUATE", "POSTGRADUATE"];
const ALLOWED_SORT_FIELDS = ["createdAt", "courseName", "price", "durationWeeks"];
const ALLOWED_SORT_ORDERS = ["asc", "desc"];

const ALLOWED_DELIVERY_MODES = ["INDIVIDUAL", "GROUP"];
const ALLOWED_COURSE_FORMATS = ["ONLINE", "PHYSICAL"];
const ALLOWED_PAYMENT_TYPES = ["FULL_PAYMENT", "TWO_INSTALLMENTS", "MONTHLY"];
const SUPPORTED_CURRENCIES = ["GBP", "USD", "EUR", "LKR"];

/**
 * The course's category (who it is for), or null when it is left empty.
 * @param {unknown} value
 * @returns {string|null}
 */
function parseCategory(value) {
  if (value === undefined || value === null || value === "") return null;
  const category = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!ALLOWED_COURSE_CATEGORIES.includes(category)) {
    const error = new Error(`Invalid course category. Allowed values are: ${ALLOWED_COURSE_CATEGORIES.join(", ")}`);
    error.statusCode = 400;
    throw error;
  }
  return category;
}

/**
 * Normalize a delivery option's format. Clients that predate formats send no
 * format at all; those options were always online, so ONLINE is the default.
 * @param {unknown} rawFormat
 * @param {string} mode - used only in the error message
 * @returns {string}
 */
function normalizeDeliveryFormat(rawFormat, mode) {
  if (rawFormat === undefined || rawFormat === null || rawFormat === "") return "ONLINE";
  const format = typeof rawFormat === "string" ? rawFormat.toUpperCase().trim() : "";
  if (!ALLOWED_COURSE_FORMATS.includes(format)) {
    const error = new Error(
      `Invalid course format '${rawFormat}' for delivery mode '${mode}'. Allowed: ${ALLOWED_COURSE_FORMATS.join(", ")}`
    );
    error.statusCode = 400;
    throw error;
  }
  return format;
}

const MAX_VENUE_LENGTH = 500;

/**
 * Normalize a physical venue: trimmed text, or null when blank.
 * @param {unknown} value
 * @returns {string|null}
 */
function normalizeVenue(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    const error = new Error("physicalVenue must be a string or null");
    error.statusCode = 400;
    throw error;
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_VENUE_LENGTH) {
    const error = new Error(`physicalVenue must be ${MAX_VENUE_LENGTH} characters or fewer`);
    error.statusCode = 400;
    throw error;
  }
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Normalize the isFree flag, accepting booleans and their string forms.
 * @param {unknown} value
 * @returns {boolean}
 */
function normalizeIsFree(value) {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  const error = new Error("isFree must be a boolean");
  error.statusCode = 400;
  throw error;
}

/**
 * The single legacy `price` column shown wherever one number is needed:
 * the online group price when offered, else any group price, else the first option.
 * @param {Array<{format: string, mode: string, price: number}>} options
 * @returns {number}
 */
function deriveLegacyPrice(options) {
  const onlineGroup = options.find((o) => o.format === "ONLINE" && o.mode === "GROUP");
  if (onlineGroup) return onlineGroup.price;
  const anyGroup = options.find((o) => o.mode === "GROUP");
  return anyGroup ? anyGroup.price : options[0].price;
}

/**
 * Validate and create a new course (LMS-COURSE-01 / COURSE-05 Extensions)
 * @param {object} inputData
 * @param {number} [userId] - Authenticated admin user ID
 * @returns {Promise<object>}
 */
/** Two courses cannot share a reference */
async function assertCourseCodeFree(code, exceptCourseId = null) {
  if (!code) return;
  const prisma = require("../config/db");
  const clash = await prisma.course.findFirst({
    where: { courseCode: code, ...(exceptCourseId ? { courseId: { not: exceptCourseId } } : {}) },
    select: { courseName: true },
  });
  if (clash) {
    const error = new Error(`The reference ${code} is already used by ${clash.courseName}`);
    error.statusCode = 409;
    throw error;
  }
}

/** A course's short reference (2-10 letters or digits, stored in capitals), or null to clear it */
function parseCourseCode(value) {
  if (value === undefined) return undefined;
  if (value === null || String(value).trim() === "") return null;
  const code = String(value).trim().toUpperCase();
  if (!/^[A-Z0-9]{2,10}$/.test(code)) {
    const error = new Error("The course reference must be 2 to 10 letters or digits, e.g. PF");
    error.statusCode = 400;
    throw error;
  }
  return code;
}

async function createCourse(inputData, userId = null) {
  if (!inputData || typeof inputData !== "object") {
    const error = new Error("Request body is required");
    error.statusCode = 400;
    throw error;
  }

  const {
    courseName,
    courseCode,
    description,
    price,
    durationWeeks,
    status,
    currencyCode,
    deliveryOptions,
    paymentOptions,
    initialBatch,
    isFree,
    physicalVenue,
  } = inputData;

  const normalizedIsFree = isFree === undefined || isFree === null ? false : normalizeIsFree(isFree);

  // 1. Validate courseName
  if (!courseName || typeof courseName !== "string" || courseName.trim().length === 0) {
    const error = new Error("Course name is required and cannot be empty");
    error.statusCode = 400;
    throw error;
  }
  const normalizedCourseName = courseName.trim();

  // 2. Validate durationWeeks (Academic Weeks)
  if (
    durationWeeks === undefined ||
    durationWeeks === null ||
    durationWeeks === "" ||
    !Number.isInteger(Number(durationWeeks)) ||
    Number(durationWeeks) < 1
  ) {
    const error = new Error("Academic Weeks is required and must be a positive integer (at least 1)");
    error.statusCode = 400;
    throw error;
  }
  const normalizedDurationWeeks = Number(durationWeeks);

  // 3. Validate & Normalize currencyCode (Defaults to GBP if not provided)
  let normalizedCurrencyCode = "GBP";
  if (currencyCode !== undefined && currencyCode !== null && currencyCode !== "") {
    if (typeof currencyCode !== "string") {
      const error = new Error(`Currency code must be a string. Supported currencies: ${SUPPORTED_CURRENCIES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    const code = currencyCode.trim().toUpperCase();
    if (!SUPPORTED_CURRENCIES.includes(code)) {
      const error = new Error(
        `Unsupported currency code "${currencyCode}". Supported currencies: ${SUPPORTED_CURRENCIES.join(", ")}`
      );
      error.statusCode = 400;
      throw error;
    }
    normalizedCurrencyCode = code;
  }

  // 4. Validate & Normalize deliveryOptions (a free course has none)
  const sanitizedDeliveryOptions = [];
  if (!normalizedIsFree && deliveryOptions !== undefined && deliveryOptions !== null) {
    if (!Array.isArray(deliveryOptions)) {
      const error = new Error("deliveryOptions must be an array");
      error.statusCode = 400;
      throw error;
    }
    const seenModes = new Set();
    for (const opt of deliveryOptions) {
      if (!opt || typeof opt !== "object") {
        const error = new Error("Each delivery option must be an object with mode and price");
        error.statusCode = 400;
        throw error;
      }
      const mode = (opt.mode || "").toUpperCase().trim();
      if (!ALLOWED_DELIVERY_MODES.includes(mode)) {
        const error = new Error(`Invalid delivery mode '${mode}'. Allowed: ${ALLOWED_DELIVERY_MODES.join(", ")}`);
        error.statusCode = 400;
        throw error;
      }
      const format = normalizeDeliveryFormat(opt.format, mode);
      const modeKey = `${format}:${mode}`;
      if (seenModes.has(modeKey)) {
        const error = new Error(`Duplicate delivery mode '${mode}' for format '${format}' in deliveryOptions`);
        error.statusCode = 400;
        throw error;
      }
      seenModes.add(modeKey);

      if (opt.price === undefined || opt.price === null || isNaN(Number(opt.price)) || Number(opt.price) < 0) {
        const error = new Error(`Price for delivery mode '${mode}' must be a non-negative number`);
        error.statusCode = 400;
        throw error;
      }
      sanitizedDeliveryOptions.push({
        format,
        mode,
        price: Number(opt.price),
        isActive: opt.isActive !== undefined ? Boolean(opt.isActive) : true,
      });
    }
  }

  // 5. Validate legacy price or derive from deliveryOptions
  let numericPrice = null;
  if (normalizedIsFree) {
    numericPrice = 0;
  } else if (price !== undefined && price !== null && price !== "" && !isNaN(Number(price))) {
    numericPrice = Number(price);
    if (numericPrice < 0) {
      const error = new Error("Price must be a valid non-negative number");
      error.statusCode = 400;
      throw error;
    }
  } else if (sanitizedDeliveryOptions.length > 0) {
    numericPrice = deriveLegacyPrice(sanitizedDeliveryOptions);
  } else {
    const error = new Error("Price is required (either directly or via deliveryOptions)");
    error.statusCode = 400;
    throw error;
  }

  // 6. Validate & Normalize paymentOptions (nothing is billed for a free course)
  const sanitizedPaymentOptions = [];
  if (!normalizedIsFree && paymentOptions !== undefined && paymentOptions !== null) {
    if (!Array.isArray(paymentOptions)) {
      const error = new Error("paymentOptions must be an array");
      error.statusCode = 400;
      throw error;
    }
    const seenTypes = new Set();
    for (const item of paymentOptions) {
      const pType = (typeof item === "string" ? item : item?.paymentType || "").toUpperCase().trim();
      if (!ALLOWED_PAYMENT_TYPES.includes(pType)) {
        const error = new Error(`Invalid payment type '${pType}'. Allowed: ${ALLOWED_PAYMENT_TYPES.join(", ")}`);
        error.statusCode = 400;
        throw error;
      }
      if (!seenTypes.has(pType)) {
        seenTypes.add(pType);
        sanitizedPaymentOptions.push({
          paymentType: pType,
          isEnabled: typeof item === "object" && item.isEnabled !== undefined ? Boolean(item.isEnabled) : true,
        });
      }
    }
  }

  // 7. Validate & Normalize status
  let normalizedStatus = "DRAFT";
  if (status !== undefined && status !== null && status !== "") {
    if (typeof status !== "string") {
      const error = new Error(`Invalid course status. Allowed values are: ${ALLOWED_COURSE_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    const upperStatus = status.trim().toUpperCase();
    if (!ALLOWED_COURSE_STATUSES.includes(upperStatus)) {
      const error = new Error(`Invalid course status. Allowed values are: ${ALLOWED_COURSE_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    normalizedStatus = upperStatus;
  }

  // 8. Normalize description
  let normalizedDescription = null;
  if (description !== undefined && description !== null && typeof description === "string") {
    const trimmed = description.trim();
    normalizedDescription = trimmed.length > 0 ? trimmed : null;
  }

  // 9. Validate optional initialBatch
  let sanitizedBatchData = null;
  let sanitizedSessions = [];
  let sanitizedExams = [];

  if (initialBatch && typeof initialBatch === "object") {
    if (!initialBatch.batchName || typeof initialBatch.batchName !== "string" || !initialBatch.batchName.trim()) {
      const error = new Error("Initial batch name is required when configuring a batch");
      error.statusCode = 400;
      throw error;
    }
    const ALLOWED_BATCH_TYPES = ["CORE_THEORY", "RAPID_REVISION"];
    const bType = (initialBatch.batchType || "CORE_THEORY").toUpperCase().trim();
    if (!ALLOWED_BATCH_TYPES.includes(bType)) {
      const error = new Error("Initial batch type must be CORE_THEORY or RAPID_REVISION");
      error.statusCode = 400;
      throw error;
    }

    sanitizedBatchData = {
      batchName: initialBatch.batchName.trim(),
      batchType: bType,
      capacity: Number(initialBatch.capacity) > 0 ? Number(initialBatch.capacity) : 50,
      accessStatus: initialBatch.accessStatus === "CLOSED" ? "CLOSED" : "OPEN",
      status: initialBatch.status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
      startDate: initialBatch.startDate ? new Date(initialBatch.startDate) : null,
      endDate: initialBatch.endDate ? new Date(initialBatch.endDate) : null,
    };

    if (Array.isArray(initialBatch.sessions)) {
      sanitizedSessions = initialBatch.sessions.map((s, idx) => ({
        sessionNumber: s.sessionNumber || idx + 1,
        title: s.title || `Week ${idx + 1} Session`,
        scheduledStartAt: new Date(s.scheduledStartAt),
        scheduledEndAt: new Date(s.scheduledEndAt),
        timezone: s.timezone || "UTC",
        liveUrl: s.liveUrl || null,
      }));
    }

    if (Array.isArray(initialBatch.exams)) {
      if (initialBatch.exams.length > 0 && (!userId || !Number.isInteger(Number(userId)))) {
        const error = new Error("Authenticated user ID is required when creating initial batch exams");
        error.statusCode = 401;
        throw error;
      }
      sanitizedExams = initialBatch.exams.map((e, idx) => {
        const examTitle = (e?.title || "").trim();
        if (!examTitle) {
          const error = new Error(`Exam #${idx + 1}: title is required`);
          error.statusCode = 400;
          throw error;
        }

        if (!e.startAt || isNaN(new Date(e.startAt).getTime())) {
          const error = new Error(`Exam "${examTitle}": valid startAt date/time is required`);
          error.statusCode = 400;
          throw error;
        }

        if (!e.endAt || isNaN(new Date(e.endAt).getTime())) {
          const error = new Error(`Exam "${examTitle}": valid endAt date/time is required`);
          error.statusCode = 400;
          throw error;
        }

        const startAtDate = new Date(e.startAt);
        const endAtDate = new Date(e.endAt);

        if (endAtDate.getTime() <= startAtDate.getTime()) {
          const error = new Error(`Exam "${examTitle}": endAt must be strictly after startAt`);
          error.statusCode = 400;
          throw error;
        }

        // Derive durationMins server-side from timestamps
        const durationMins = Math.round((endAtDate.getTime() - startAtDate.getTime()) / (1000 * 60));
        if (durationMins <= 0) {
          const error = new Error(`Exam "${examTitle}": duration must be greater than 0 minutes`);
          error.statusCode = 400;
          throw error;
        }

        // Validate totalMarks
        if (e.totalMarks === undefined || e.totalMarks === null || e.totalMarks === "" || isNaN(Number(e.totalMarks))) {
          const error = new Error(`Exam "${examTitle}": totalMarks is required and must be a number`);
          error.statusCode = 400;
          throw error;
        }
        const numericTotalMarks = Number(e.totalMarks);
        if (numericTotalMarks <= 0) {
          const error = new Error(`Exam "${examTitle}": totalMarks must be strictly greater than 0`);
          error.statusCode = 400;
          throw error;
        }

        // Validate passMarks
        if (e.passMarks === undefined || e.passMarks === null || e.passMarks === "" || isNaN(Number(e.passMarks))) {
          const error = new Error(`Exam "${examTitle}": passMarks is required and must be a number`);
          error.statusCode = 400;
          throw error;
        }
        const numericPassMarks = Number(e.passMarks);
        if (numericPassMarks < 0) {
          const error = new Error(`Exam "${examTitle}": passMarks must be non-negative (>= 0)`);
          error.statusCode = 400;
          throw error;
        }
        if (numericPassMarks > numericTotalMarks) {
          const error = new Error(`Exam "${examTitle}": passMarks (${numericPassMarks}) cannot exceed totalMarks (${numericTotalMarks})`);
          error.statusCode = 400;
          throw error;
        }

        const eType = (e.examType || "MOCK").toUpperCase().trim();
        const ALLOWED_EXAM_TYPES = ["MIDTERM", "FINAL", "QUIZ", "MOCK"];
        if (!ALLOWED_EXAM_TYPES.includes(eType)) {
          const error = new Error(`Exam "${examTitle}": invalid examType '${eType}'. Allowed: ${ALLOWED_EXAM_TYPES.join(", ")}`);
          error.statusCode = 400;
          throw error;
        }

        // Explicit status assignment: new course exams are unpublished DRAFT by default
        let examStatus = "DRAFT";
        if (e.status !== undefined && e.status !== null && e.status !== "") {
          const s = String(e.status).toUpperCase().trim();
          const ALLOWED_EXAM_STATUSES = ["DRAFT", "PUBLISHED", "COMPLETED"];
          if (!ALLOWED_EXAM_STATUSES.includes(s)) {
            const error = new Error(`Exam "${examTitle}": invalid status '${s}'. Allowed: ${ALLOWED_EXAM_STATUSES.join(", ")}`);
            error.statusCode = 400;
            throw error;
          }
          examStatus = s;
        }

        return {
          title: examTitle,
          examType: eType,
          startAt: startAtDate,
          endAt: endAtDate,
          totalMarks: numericTotalMarks,
          passMarks: numericPassMarks,
          durationMins,
          status: examStatus,
          createdBy: Number(userId),
        };
      });
    }
  }

  // 10. Sanitize initial modules if provided
  let sanitizedModules = [];
  if (Array.isArray(inputData.modules) && inputData.modules.length > 0) {
    sanitizedModules = inputData.modules
      .filter((m) => m && typeof m.moduleName === "string" && m.moduleName.trim().length > 0)
      .map((m, idx) => ({
        moduleName: m.moduleName.trim(),
        moduleOrder: typeof m.moduleOrder === "number" && m.moduleOrder > 0 ? m.moduleOrder : idx + 1,
        description: m.description ? String(m.description).trim() : null,
        status: m.status && ALLOWED_MODULE_STATUSES.includes(m.status.toUpperCase()) ? m.status.toUpperCase() : "ACTIVE",
        bannerImageUrl: m.bannerImageUrl ? String(m.bannerImageUrl).trim() : null,
        curriculumText: m.curriculumText ? String(m.curriculumText).trim() : null,
        curriculumPdfUrl: m.curriculumPdfUrl ? String(m.curriculumPdfUrl).trim() : null,
      }));
  }

  // 10b. Featured on the website, and an optional limited-time offer to launch with.
  // The offer is checked against the delivery prices above and saved in the same transaction.
  let normalizedIsFeatured = false;
  if (inputData.isFeatured !== undefined && inputData.isFeatured !== null) {
    if (typeof inputData.isFeatured !== "boolean") {
      const error = new Error("isFeatured must be a boolean");
      error.statusCode = 400;
      throw error;
    }
    normalizedIsFeatured = inputData.isFeatured;
  }

  let sanitizedOffer = null;
  if (inputData.offer !== undefined && inputData.offer !== null) {
    if (normalizedIsFree) {
      const error = new Error("A free course cannot have a limited-time offer");
      error.statusCode = 400;
      throw error;
    }
    sanitizedOffer = { ...parseOfferInput(inputData.offer, sanitizedDeliveryOptions), createdBy: userId || null };
  }

  await assertCourseCodeFree(parseCourseCode(courseCode));

  // 11. Build sanitized payload for repository
  const coursePayload = {
    courseName: normalizedCourseName,
    courseCode: parseCourseCode(courseCode) ?? null,
    category: parseCategory(inputData.category),
    description: normalizedDescription,
    price: numericPrice,
    durationWeeks: normalizedDurationWeeks,
    status: normalizedStatus,
    currencyCode: normalizedCurrencyCode,
    isFree: normalizedIsFree,
    isFeatured: normalizedIsFeatured,
    featuredAt: normalizedIsFeatured ? new Date() : null,
    // A venue only means something while the course is offered physically
    physicalVenue: sanitizedDeliveryOptions.some((o) => o.format === "PHYSICAL")
      ? normalizeVenue(physicalVenue)
      : null,
  };

  if (
    sanitizedDeliveryOptions.length > 0 ||
    sanitizedPaymentOptions.length > 0 ||
    sanitizedBatchData !== null ||
    sanitizedModules.length > 0 ||
    sanitizedOffer !== null
  ) {
    return await courseRepository.createCourseWithRelations(
      coursePayload,
      sanitizedDeliveryOptions,
      sanitizedPaymentOptions,
      sanitizedBatchData,
      sanitizedSessions,
      sanitizedExams,
      sanitizedModules,
      sanitizedOffer
    );
  }

  return await courseRepository.createCourse(coursePayload);
}

/**
 * Retrieve and filter courses (LMS-COURSE-02)
 * @param {object} queryParams
 * @returns {Promise<Array<object>>}
 */
async function getCourses(queryParams = {}) {
  const {
    search,
    status,
    minPrice,
    maxPrice,
    minDurationWeeks,
    maxDurationWeeks,
    sortBy = "createdAt",
    sortOrder = "desc",
  } = queryParams;

  const where = {};

  // 1. Text search across courseName and description
  if (search !== undefined && search !== null && typeof search === "string") {
    const trimmedSearch = search.trim();
    if (trimmedSearch.length > 0) {
      where.OR = [
        { courseName: { contains: trimmedSearch, mode: "insensitive" } },
        { description: { contains: trimmedSearch, mode: "insensitive" } },
      ];
    }
  }

  // 2. Status filter validation
  if (status !== undefined && status !== null && status !== "") {
    if (typeof status !== "string") {
      const error = new Error(`Invalid course status. Allowed values are: ${ALLOWED_COURSE_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    const upperStatus = status.trim().toUpperCase();
    if (!ALLOWED_COURSE_STATUSES.includes(upperStatus)) {
      const error = new Error(`Invalid course status. Allowed values are: ${ALLOWED_COURSE_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    where.status = upperStatus;
  }

  // 3. Price range validation
  let numMinPrice;
  let numMaxPrice;

  if (minPrice !== undefined && minPrice !== null && minPrice !== "") {
    numMinPrice = Number(minPrice);
    if (isNaN(numMinPrice) || numMinPrice < 0) {
      const error = new Error("Minimum price must be a valid non-negative number");
      error.statusCode = 400;
      throw error;
    }
  }

  if (maxPrice !== undefined && maxPrice !== null && maxPrice !== "") {
    numMaxPrice = Number(maxPrice);
    if (isNaN(numMaxPrice) || numMaxPrice < 0) {
      const error = new Error("Maximum price must be a valid non-negative number");
      error.statusCode = 400;
      throw error;
    }
  }

  if (numMinPrice !== undefined && numMaxPrice !== undefined && numMinPrice > numMaxPrice) {
    const error = new Error("Minimum price cannot be greater than maximum price");
    error.statusCode = 400;
    throw error;
  }

  if (numMinPrice !== undefined || numMaxPrice !== undefined) {
    where.price = {};
    if (numMinPrice !== undefined) where.price.gte = numMinPrice;
    if (numMaxPrice !== undefined) where.price.lte = numMaxPrice;
  }

  // 4. Duration range validation
  let numMinDuration;
  let numMaxDuration;

  if (minDurationWeeks !== undefined && minDurationWeeks !== null && minDurationWeeks !== "") {
    numMinDuration = Number(minDurationWeeks);
    if (!Number.isInteger(numMinDuration) || numMinDuration < 1) {
      const error = new Error("Minimum duration in weeks must be a positive integer (at least 1)");
      error.statusCode = 400;
      throw error;
    }
  }

  if (maxDurationWeeks !== undefined && maxDurationWeeks !== null && maxDurationWeeks !== "") {
    numMaxDuration = Number(maxDurationWeeks);
    if (!Number.isInteger(numMaxDuration) || numMaxDuration < 1) {
      const error = new Error("Maximum duration in weeks must be a positive integer (at least 1)");
      error.statusCode = 400;
      throw error;
    }
  }

  if (numMinDuration !== undefined && numMaxDuration !== undefined && numMinDuration > numMaxDuration) {
    const error = new Error("Minimum duration weeks cannot be greater than maximum duration weeks");
    error.statusCode = 400;
    throw error;
  }

  if (numMinDuration !== undefined || numMaxDuration !== undefined) {
    where.durationWeeks = {};
    if (numMinDuration !== undefined) where.durationWeeks.gte = numMinDuration;
    if (numMaxDuration !== undefined) where.durationWeeks.lte = numMaxDuration;
  }

  // 5. Sorting validation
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

  return await courseRepository.getCourses({ where, orderBy });
}

/**
 * Get all courses with optional filters (alias)
 */
async function getAllCourses(filters = {}) {
  return await getCourses(filters);
}

/**
 * Retrieve single course by ID (LMS-COURSE-02)
 * @param {string|number} courseIdParam
 * @returns {Promise<object>}
 */
async function getCourseById(courseIdParam) {
  if (
    courseIdParam === undefined ||
    courseIdParam === null ||
    courseIdParam === "" ||
    !Number.isInteger(Number(courseIdParam)) ||
    Number(courseIdParam) <= 0
  ) {
    const error = new Error("Invalid course ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const numericCourseId = Number(courseIdParam);
  const course = await courseRepository.getCourseById(numericCourseId);

  if (!course) {
    const error = new Error("Course not found");
    error.statusCode = 404;
    throw error;
  }

  return course;
}

/**
 * Update an existing course (LMS-COURSE-03)
 * @param {string|number} courseIdParam
 * @param {object} inputData
 * @returns {Promise<object>}
 */
async function updateCourse(courseIdParam, inputData, userId = null) {
  // 1. Validate courseId
  if (
    courseIdParam === undefined ||
    courseIdParam === null ||
    courseIdParam === "" ||
    !Number.isInteger(Number(courseIdParam)) ||
    Number(courseIdParam) <= 0
  ) {
    const error = new Error("Invalid course ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }
  const numericCourseId = Number(courseIdParam);

  // 2. Validate inputData existence and non-emptiness
  if (!inputData || typeof inputData !== "object" || Array.isArray(inputData)) {
    const error = new Error("Request body is required");
    error.statusCode = 400;
    throw error;
  }

  const inputKeys = Object.keys(inputData);
  if (inputKeys.length === 0) {
    const error = new Error("At least one valid field must be provided for update");
    error.statusCode = 400;
    throw error;
  }

  // 3. Reject immutable / disallowed fields
  const ALLOWED_UPDATE_FIELDS = [
    "courseName",
    "courseCode",
    "category",
    "description",
    "price",
    "durationWeeks",
    "status",
    "currencyCode",
    "deliveryOptions",
    "paymentOptions",
    "isFree",
    "physicalVenue",
  ];
  for (const key of inputKeys) {
    if (key === "courseId" || key === "createdAt") {
      const error = new Error(`Field '${key}' is immutable and cannot be updated`);
      error.statusCode = 400;
      throw error;
    }
    if (!ALLOWED_UPDATE_FIELDS.includes(key)) {
      const error = new Error(`Unknown or unsupported field: '${key}'`);
      error.statusCode = 400;
      throw error;
    }
  }

  const sanitizedPayload = {};
  let sanitizedDeliveryOptions = null;
  let sanitizedPaymentOptions = null;

  // 4. Validate & Normalize courseName
  if (inputData.courseName !== undefined) {
    if (
      inputData.courseName === null ||
      typeof inputData.courseName !== "string" ||
      inputData.courseName.trim().length === 0
    ) {
      const error = new Error("Course name cannot be empty");
      error.statusCode = 400;
      throw error;
    }
    sanitizedPayload.courseName = inputData.courseName.trim();
  }
  if (inputData.courseCode !== undefined) {
    sanitizedPayload.courseCode = parseCourseCode(inputData.courseCode);
    await assertCourseCodeFree(sanitizedPayload.courseCode, Number(courseIdParam));
  }

  if (inputData.category !== undefined) sanitizedPayload.category = parseCategory(inputData.category);

  // 5. Validate & Normalize description
  if (inputData.description !== undefined) {
    if (inputData.description === null) {
      sanitizedPayload.description = null;
    } else if (typeof inputData.description === "string") {
      const trimmed = inputData.description.trim();
      sanitizedPayload.description = trimmed.length > 0 ? trimmed : null;
    } else {
      const error = new Error("Description must be a string or null");
      error.statusCode = 400;
      throw error;
    }
  }

  // 6. Validate & Normalize price
  if (inputData.price !== undefined) {
    if (inputData.price === null || inputData.price === "" || isNaN(Number(inputData.price))) {
      const error = new Error("Price must be a valid number");
      error.statusCode = 400;
      throw error;
    }
    const numericPrice = Number(inputData.price);
    if (numericPrice < 0) {
      const error = new Error("Price must be a valid non-negative number");
      error.statusCode = 400;
      throw error;
    }
    sanitizedPayload.price = numericPrice;
  }

  // 7. Validate & Normalize durationWeeks
  if (inputData.durationWeeks !== undefined) {
    if (
      inputData.durationWeeks === null ||
      inputData.durationWeeks === "" ||
      !Number.isInteger(Number(inputData.durationWeeks)) ||
      Number(inputData.durationWeeks) < 1
    ) {
      const error = new Error("Academic Weeks must be a positive integer (at least 1)");
      error.statusCode = 400;
      throw error;
    }
    sanitizedPayload.durationWeeks = Number(inputData.durationWeeks);
  }

  // 8. Validate & Normalize status
  if (inputData.status !== undefined) {
    if (inputData.status === null || typeof inputData.status !== "string") {
      const error = new Error(`Invalid course status. Allowed values are: ${ALLOWED_COURSE_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    const upperStatus = inputData.status.trim().toUpperCase();
    if (!ALLOWED_COURSE_STATUSES.includes(upperStatus)) {
      const error = new Error(`Invalid course status. Allowed values are: ${ALLOWED_COURSE_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    sanitizedPayload.status = upperStatus;
  }

  // 9. Validate & Normalize currencyCode
  if (inputData.currencyCode !== undefined) {
    if (inputData.currencyCode === null) {
      sanitizedPayload.currencyCode = null;
    } else if (
      typeof inputData.currencyCode === "string" &&
      SUPPORTED_CURRENCIES.includes(inputData.currencyCode.trim().toUpperCase())
    ) {
      sanitizedPayload.currencyCode = inputData.currencyCode.trim().toUpperCase();
    } else {
      const error = new Error(
        `Currency code must be one of: ${SUPPORTED_CURRENCIES.join(", ")} or null`
      );
      error.statusCode = 400;
      throw error;
    }
  }

  // 10. Validate & Normalize deliveryOptions
  if (inputData.deliveryOptions !== undefined) {
    if (inputData.deliveryOptions === null) {
      sanitizedDeliveryOptions = [];
    } else if (!Array.isArray(inputData.deliveryOptions)) {
      const error = new Error("deliveryOptions must be an array or null");
      error.statusCode = 400;
      throw error;
    } else {
      sanitizedDeliveryOptions = [];
      const seen = new Set();
      for (const opt of inputData.deliveryOptions) {
        const mode = (opt.mode || "").toUpperCase().trim();
        if (!ALLOWED_DELIVERY_MODES.includes(mode)) {
          const error = new Error(`Invalid delivery mode '${mode}'`);
          error.statusCode = 400;
          throw error;
        }
        const format = normalizeDeliveryFormat(opt.format, mode);
        const modeKey = `${format}:${mode}`;
        if (seen.has(modeKey)) {
          const error = new Error(`Duplicate delivery mode '${mode}' for format '${format}'`);
          error.statusCode = 400;
          throw error;
        }
        seen.add(modeKey);
        if (opt.price === undefined || isNaN(Number(opt.price)) || Number(opt.price) < 0) {
          const error = new Error(`Price for delivery mode '${mode}' must be non-negative`);
          error.statusCode = 400;
          throw error;
        }
        sanitizedDeliveryOptions.push({
          format,
          mode,
          price: Number(opt.price),
          isActive: opt.isActive !== undefined ? Boolean(opt.isActive) : true,
        });
      }
    }
  }

  // 11. Validate & Normalize paymentOptions
  if (inputData.paymentOptions !== undefined) {
    if (inputData.paymentOptions === null) {
      sanitizedPaymentOptions = [];
    } else if (!Array.isArray(inputData.paymentOptions)) {
      const error = new Error("paymentOptions must be an array or null");
      error.statusCode = 400;
      throw error;
    } else {
      sanitizedPaymentOptions = [];
      const seen = new Set();
      for (const item of inputData.paymentOptions) {
        const pType = (typeof item === "string" ? item : item?.paymentType || "").toUpperCase().trim();
        if (!ALLOWED_PAYMENT_TYPES.includes(pType)) {
          const error = new Error(`Invalid payment type '${pType}'`);
          error.statusCode = 400;
          throw error;
        }
        if (!seen.has(pType)) {
          seen.add(pType);
          sanitizedPaymentOptions.push({
            paymentType: pType,
            isEnabled: typeof item === "object" && item.isEnabled !== undefined ? Boolean(item.isEnabled) : true,
          });
        }
      }
    }
  }

  // 11b. Validate & Normalize isFree. Making a course free drops its prices and
  // payment plans, whatever else the request carried.
  if (inputData.isFree !== undefined) {
    sanitizedPayload.isFree = normalizeIsFree(inputData.isFree);
    if (sanitizedPayload.isFree) {
      sanitizedPayload.price = 0;
      sanitizedDeliveryOptions = [];
      sanitizedPaymentOptions = [];
    }
  }

  // 11c. Validate & Normalize physicalVenue
  if (inputData.physicalVenue !== undefined) {
    sanitizedPayload.physicalVenue = normalizeVenue(inputData.physicalVenue);
  }

  // 12. Verify course existence
  const existingCourse = await courseRepository.getCourseById(numericCourseId);
  if (!existingCourse) {
    const error = new Error("Course not found");
    error.statusCode = 404;
    throw error;
  }

  // 12b. The venue follows the physical format: it is cleared when the course is
  // no longer offered physically, and a change to it while the course is
  // offered physically is announced to its students.
  const offersPhysical =
    sanitizedDeliveryOptions !== null
      ? sanitizedDeliveryOptions.some((o) => o.format === "PHYSICAL")
      : (existingCourse.deliveryOptions || []).some((o) => (o.format || "ONLINE") === "PHYSICAL");
  const previousVenue = existingCourse.physicalVenue ?? null;
  if (!offersPhysical && (previousVenue !== null || sanitizedPayload.physicalVenue !== undefined)) {
    sanitizedPayload.physicalVenue = null;
  }
  const nextVenue = sanitizedPayload.physicalVenue !== undefined ? sanitizedPayload.physicalVenue : previousVenue;
  const venueChanged = offersPhysical && nextVenue !== previousVenue;

  // 13. Execute update in repository
  const updatedCourse = await courseRepository.updateCourse(
    numericCourseId,
    sanitizedPayload,
    sanitizedDeliveryOptions,
    sanitizedPaymentOptions
  );

  // 14. Announce a venue change. The course is already saved, so a failed
  // notification is reported to the caller rather than undoing the update.
  if (venueChanged) {
    let venueNotification;
    if (!Number.isInteger(Number(userId)) || Number(userId) <= 0) {
      venueNotification = { notified: false, recipientCount: 0, error: "No authenticated admin to send the notification as" };
    } else {
      try {
        venueNotification = await courseNotificationService.notifyVenueChange({
          course: { courseId: numericCourseId, courseName: updatedCourse?.courseName || existingCourse.courseName },
          previousVenue,
          newVenue: nextVenue,
          createdBy: Number(userId),
        });
      } catch (err) {
        console.error(`Failed to notify students of venue change [courseId=${numericCourseId}]:`, err.message);
        venueNotification = { notified: false, recipientCount: 0, error: "Students could not be notified of the venue change" };
      }
    }
    return { ...updatedCourse, venueNotification };
  }

  return updatedCourse;
}

/**
 * Delete a course (LMS-COURSE-04)
 * @param {string|number} courseIdParam
 * @returns {Promise<object>}
 */
async function deleteCourse(courseIdParam) {
  // 1. Validate courseIdParam
  if (
    courseIdParam === undefined ||
    courseIdParam === null ||
    courseIdParam === "" ||
    !Number.isInteger(Number(courseIdParam)) ||
    Number(courseIdParam) <= 0
  ) {
    const error = new Error("Invalid course ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }
  const numericCourseId = Number(courseIdParam);

  // 2. Check course existence and dependent record counts
  const courseWithCounts = await courseRepository.getCourseWithDependencyCounts(numericCourseId);
  if (!courseWithCounts) {
    const error = new Error("Course not found");
    error.statusCode = 404;
    throw error;
  }

  // 3. Relational integrity check
  const { _count } = courseWithCounts;
  const dependencies = [];
  if (_count.batches > 0) dependencies.push(`${_count.batches} batch(es)`);
  if (_count.modules > 0) dependencies.push(`${_count.modules} module(s)`);
  if (_count.questionBank > 0) dependencies.push(`${_count.questionBank} question bank item(s)`);
  if (_count.paymentPlans > 0) dependencies.push(`${_count.paymentPlans} payment plan(s)`);
  if (_count.lecturerAssignments > 0) dependencies.push(`${_count.lecturerAssignments} lecturer assignment(s)`);

  if (dependencies.length > 0) {
    const error = new Error(
      `Cannot delete course: dependent records exist (${dependencies.join(", ")}). Please remove or reassign them first.`
    );
    error.statusCode = 409;
    throw error;
  }

  // 4. Perform database deletion
  const deleted = await courseRepository.deleteCourse(numericCourseId);

  // 5. Clean up the cover image without blocking the response (deleteFile logs its own failures)
  if (deleted?.coverImageKey) {
    storageService.deleteFile(deleted.coverImageKey);
  }

  return deleted;
}

module.exports = {
  createCourse,
  getCourses,
  getAllCourses,
  getCourseById,
  updateCourse,
  deleteCourse,
  ALLOWED_COURSE_STATUSES,
  ALLOWED_SORT_FIELDS,
  ALLOWED_SORT_ORDERS,
  ALLOWED_COURSE_FORMATS,
  listModules,
  createModule,
  updateModule,
  deleteModule,
};

// ==========================================
// MODULE SERVICE FUNCTIONS
// ==========================================

const storageService = require("./storage.service");

const ALLOWED_MODULE_STATUSES = ["ACTIVE", "INACTIVE"];
const ALLOWED_BANNER_MIMES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const ALLOWED_CURRICULUM_MIMES = ["application/pdf"];

/**
 * List all modules for a course
 * @param {number|string} courseId
 * @returns {Promise<Array>}
 */
async function listModules(courseId) {
  if (!courseId || !Number.isInteger(Number(courseId)) || Number(courseId) <= 0) {
    const error = new Error("Course ID is required and must be a positive integer");
    error.statusCode = 400;
    throw error;
  }
  const course = await courseRepository.getCourseById(Number(courseId));
  if (!course) {
    const error = new Error("Course not found");
    error.statusCode = 404;
    throw error;
  }
  return await courseRepository.getModulesByCourseId(Number(courseId));
}

/**
 * Create a new module for a course
 * Handles optional R2 banner image upload and curriculum PDF upload
 * @param {number|string} courseId
 * @param {object} inputData
 * @param {Express.Multer.File|null} bannerFile
 * @param {Express.Multer.File|null} curriculumFile
 * @returns {Promise<object>}
 */
async function createModule(courseId, inputData, bannerFile = null, curriculumFile = null) {
  const numericCourseId = Number(courseId);

  // Validate courseId
  if (!courseId || !Number.isInteger(numericCourseId) || numericCourseId <= 0) {
    const error = new Error("Course ID is required and must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  // Validate course exists
  const course = await courseRepository.getCourseById(numericCourseId);
  if (!course) {
    const error = new Error("Course not found");
    error.statusCode = 404;
    throw error;
  }

  const { moduleName, description, status, curriculumText } = inputData;

  // Validate moduleName
  if (!moduleName || typeof moduleName !== "string" || moduleName.trim().length === 0) {
    const error = new Error("Module name is required and cannot be empty");
    error.statusCode = 400;
    throw error;
  }

  // Validate status if provided
  if (status !== undefined && !ALLOWED_MODULE_STATUSES.includes(status.toUpperCase())) {
    const error = new Error(`Invalid status. Allowed values: ${ALLOWED_MODULE_STATUSES.join(", ")}`);
    error.statusCode = 400;
    throw error;
  }

  // Validate banner image file if provided
  if (bannerFile) {
    if (!ALLOWED_BANNER_MIMES.includes(bannerFile.mimetype)) {
      const error = new Error("Banner image must be a JPEG, PNG, WebP, or GIF");
      error.statusCode = 400;
      throw error;
    }
  }

  // Validate curriculum PDF if provided
  if (curriculumFile) {
    if (!ALLOWED_CURRICULUM_MIMES.includes(curriculumFile.mimetype)) {
      const error = new Error("Curriculum file must be a PDF");
      error.statusCode = 400;
      throw error;
    }
  }

  // Auto-assign order
  const moduleOrder = await courseRepository.getNextModuleOrder(numericCourseId);

  // Upload banner image to R2 if provided
  let bannerImageUrl = null;
  if (bannerFile) {
    const uploadResult = await storageService.uploadFile({
      buffer: bannerFile.buffer,
      originalname: bannerFile.originalname,
      mimetype: bannerFile.mimetype,
      folder: "module-banners",
    });
    bannerImageUrl = uploadResult.fileUrl;
  }

  // Upload curriculum PDF to R2 if provided
  let curriculumPdfUrl = null;
  if (curriculumFile) {
    try {
      const uploadResult = await storageService.uploadFile({
        buffer: curriculumFile.buffer,
        originalname: curriculumFile.originalname,
        mimetype: curriculumFile.mimetype,
        folder: "module-curricula",
      });
      curriculumPdfUrl = uploadResult.fileUrl;
    } catch (err) {
      // Clean up banner if curriculum upload fails
      if (bannerImageUrl) {
        const bannerKey = storageService.extractKeyFromUrl(bannerImageUrl);
        await storageService.deleteFile(bannerKey);
      }
      throw err;
    }
  }

  return await courseRepository.createModule(numericCourseId, {
    moduleName: moduleName.trim(),
    moduleOrder,
    description: description ? description.trim() : null,
    status: status ? status.toUpperCase() : "ACTIVE",
    bannerImageUrl,
    curriculumText: curriculumText ? curriculumText.trim() : null,
    curriculumPdfUrl,
  });
}

/**
 * Update a module's details
 * @param {number|string} courseId
 * @param {number|string} moduleId
 * @param {object} inputData
 * @param {Express.Multer.File|null} bannerFile
 * @param {Express.Multer.File|null} curriculumFile
 * @returns {Promise<object>}
 */
async function updateModule(courseId, moduleId, inputData, bannerFile = null, curriculumFile = null) {
  const numericCourseId = Number(courseId);
  const numericModuleId = Number(moduleId);

  if (!numericCourseId || !Number.isInteger(numericCourseId) || numericCourseId <= 0) {
    const error = new Error("Course ID is required and must be a positive integer");
    error.statusCode = 400;
    throw error;
  }
  if (!numericModuleId || !Number.isInteger(numericModuleId) || numericModuleId <= 0) {
    const error = new Error("Module ID is required and must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  // Validate status if provided
  const { moduleName, description, status, curriculumText } = inputData;
  if (status !== undefined && !ALLOWED_MODULE_STATUSES.includes(status.toUpperCase())) {
    const error = new Error(`Invalid status. Allowed values: ${ALLOWED_MODULE_STATUSES.join(", ")}`);
    error.statusCode = 400;
    throw error;
  }

  // Validate banner file
  if (bannerFile && !ALLOWED_BANNER_MIMES.includes(bannerFile.mimetype)) {
    const error = new Error("Banner image must be a JPEG, PNG, WebP, or GIF");
    error.statusCode = 400;
    throw error;
  }

  // Validate curriculum PDF
  if (curriculumFile && !ALLOWED_CURRICULUM_MIMES.includes(curriculumFile.mimetype)) {
    const error = new Error("Curriculum file must be a PDF");
    error.statusCode = 400;
    throw error;
  }

  // Upload new banner to R2 if provided
  let bannerImageUrl;
  if (bannerFile) {
    const uploadResult = await storageService.uploadFile({
      buffer: bannerFile.buffer,
      originalname: bannerFile.originalname,
      mimetype: bannerFile.mimetype,
      folder: "module-banners",
    });
    bannerImageUrl = uploadResult.fileUrl;
  }

  // Upload new curriculum PDF to R2 if provided
  let curriculumPdfUrl;
  if (curriculumFile) {
    const uploadResult = await storageService.uploadFile({
      buffer: curriculumFile.buffer,
      originalname: curriculumFile.originalname,
      mimetype: curriculumFile.mimetype,
      folder: "module-curricula",
    });
    curriculumPdfUrl = uploadResult.fileUrl;
  }

  const updateData = {
    ...(moduleName !== undefined && { moduleName: moduleName.trim() }),
    ...(description !== undefined && { description: description ? description.trim() : null }),
    ...(status !== undefined && { status: status.toUpperCase() }),
    ...(curriculumText !== undefined && { curriculumText: curriculumText ? curriculumText.trim() : null }),
    ...(bannerImageUrl !== undefined && { bannerImageUrl }),
    ...(curriculumPdfUrl !== undefined && { curriculumPdfUrl }),
  };

  const updated = await courseRepository.updateModule(numericModuleId, numericCourseId, updateData);
  if (!updated) {
    const error = new Error("Module not found or does not belong to this course");
    error.statusCode = 404;
    throw error;
  }
  return updated;
}

/**
 * Delete a module and clean up its R2 assets
 * @param {number|string} courseId
 * @param {number|string} moduleId
 * @returns {Promise<object>}
 */
async function deleteModule(courseId, moduleId) {
  const numericCourseId = Number(courseId);
  const numericModuleId = Number(moduleId);

  if (!numericCourseId || !Number.isInteger(numericCourseId) || numericCourseId <= 0) {
    const error = new Error("Course ID is required and must be a positive integer");
    error.statusCode = 400;
    throw error;
  }
  if (!numericModuleId || !Number.isInteger(numericModuleId) || numericModuleId <= 0) {
    const error = new Error("Module ID is required and must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const deleted = await courseRepository.deleteModule(numericModuleId, numericCourseId);
  if (!deleted) {
    const error = new Error("Module not found or does not belong to this course");
    error.statusCode = 404;
    throw error;
  }

  // Clean up R2 assets asynchronously (don't block the response)
  if (deleted.bannerImageUrl) {
    const key = storageService.extractKeyFromUrl(deleted.bannerImageUrl);
    storageService.deleteFile(key).catch((err) =>
      console.error(`Failed to delete module banner [moduleId=${numericModuleId}]:`, err.message)
    );
  }
  if (deleted.curriculumPdfUrl) {
    const key = storageService.extractKeyFromUrl(deleted.curriculumPdfUrl);
    storageService.deleteFile(key).catch((err) =>
      console.error(`Failed to delete module curriculum PDF [moduleId=${numericModuleId}]:`, err.message)
    );
  }

  return deleted;
}
