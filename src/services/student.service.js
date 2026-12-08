const bcrypt = require("bcryptjs");
const { normalizeTeam, DEFAULT_STUDENT_TEAM } = require("../config/studentTeams");
const prisma = require("../config/db");
const studentRepository = require("../repositories/student.repository");
const emailService = require("./email.service");
const coursePriceService = require("./coursePrice.service");
const { createToken } = require("../middleware/auth.middleware");
const { buildRegistrationPlan } = require("../utils/registrationPaymentPlan");

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BCRYPT_SALT_ROUNDS = 10;
const ALLOWED_USER_STATUSES = ["ACTIVE", "INACTIVE", "PENDING"];
const ALLOWED_SORT_FIELDS = ["createdAt", "fullName", "email", "studentCode"];
const ALLOWED_SORT_ORDERS = ["asc", "desc"];

/**
 * Generate a sequential student registration code (e.g. STU-2026-0001, STU-2026-0002, etc.)
 * in order of student additions.
 * @returns {Promise<string>}
 */
async function generateStudentCode() {
  const currentYear = new Date().getFullYear();
  const students = await prisma.student.findMany({
    select: { studentCode: true },
  });

  let maxSeq = 0;
  const yearPrefix = `STU-${currentYear}-`;
  for (const s of students) {
    if (s.studentCode) {
      if (s.studentCode.startsWith(yearPrefix)) {
        const numPart = s.studentCode.slice(yearPrefix.length);
        const parsed = parseInt(numPart, 10);
        // Ignore legacy 5-digit random numbers (>= 10000) so sequential 1, 2, 3 starts cleanly
        if (!isNaN(parsed) && parsed < 10000 && parsed > maxSeq) {
          maxSeq = parsed;
        }
      } else if (/^STU-\d+$/i.test(s.studentCode)) {
        const numPart = s.studentCode.replace(/^STU-/i, "");
        const parsed = parseInt(numPart, 10);
        if (!isNaN(parsed) && parsed < 10000 && parsed > maxSeq) {
          maxSeq = parsed;
        }
      }
    }
  }

  let nextSeq = maxSeq > 0 ? maxSeq + 1 : Math.max(1, students.length + 1);
  let unique = false;
  let candidateCode = "";

  while (!unique) {
    const padded = String(nextSeq).padStart(4, "0");
    candidateCode = `STU-${currentYear}-${padded}`;

    const existing = await studentRepository.findStudentByCode(candidateCode);
    if (!existing) {
      unique = true;
    } else {
      nextSeq++;
    }
  }

  return candidateCode;
}

/**
 * Validate and register a new student
 * @param {object} inputData
 * @returns {Promise<object>}
 */
async function registerStudent(inputData, options = {}) {
  if (!inputData || typeof inputData !== "object") {
    const error = new Error("Request body is required");
    error.statusCode = 400;
    throw error;
  }

  const {
    fullName,
    email,
    password,
    phone,
    dob,
    address,
    country,
    studentCode: customCode,
    courseId,
    batchId,
    enrollmentType,
    startDate,
    endDate,
    paymentPlan,
    team,
  } = inputData;

  // The student's team in the course they are enrolled in (validated here, as
  // registration has no validator middleware)
  const normalizedTeam = team === undefined || team === null || team === "" ? DEFAULT_STUDENT_TEAM : normalizeTeam(team);


  // 1. Validate fullName
  if (!fullName || typeof fullName !== "string" || fullName.trim().length < 2) {
    const error = new Error("Full name is required and must be at least 2 characters long");
    error.statusCode = 400;
    throw error;
  }
  const normalizedFullName = fullName.trim();

  // 2. Validate email
  if (!email || typeof email !== "string" || !EMAIL_REGEX.test(email.trim())) {
    const error = new Error("A valid email address is required");
    error.statusCode = 400;
    throw error;
  }
  const normalizedEmail = email.trim().toLowerCase();

  // 3. Validate password
  if (!password || typeof password !== "string" || password.length < 8) {
    const error = new Error("Password is required and must be at least 8 characters long");
    error.statusCode = 400;
    throw error;
  }

  // 4. Validate optional phone
  let normalizedPhone = null;
  if (phone !== undefined && phone !== null && typeof phone === "string") {
    const trimmedPhone = phone.trim();
    if (trimmedPhone.length > 0) {
      normalizedPhone = trimmedPhone;
    }
  }

  // 5. Validate optional DOB
  let parsedDob = null;
  if (dob !== undefined && dob !== null && dob !== "") {
    const dateObj = new Date(dob);
    if (isNaN(dateObj.getTime())) {
      const error = new Error("Invalid date of birth format. Please provide a valid date");
      error.statusCode = 400;
      throw error;
    }
    parsedDob = dateObj;
  }

  // 6. Validate optional address and country
  let normalizedAddress = null;
  const addressParts = [];
  if (address && typeof address === "string" && address.trim().length > 0) {
    addressParts.push(address.trim());
  }
  if (country && typeof country === "string" && country.trim().length > 0) {
    addressParts.push(country.trim());
  }
  if (addressParts.length > 0) {
    normalizedAddress = addressParts.join(", ");
  }

  // 7. Check for duplicate email
  const existingUser = await studentRepository.findUserByEmail(normalizedEmail);
  if (existingUser) {
    const error = new Error("An account with this email address already exists");
    error.statusCode = 409;
    throw error;
  }

  // 8. Hash password
  const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);

  // 9. Generate or validate student code
  let finalStudentCode;
  if (customCode && typeof customCode === "string" && customCode.trim().length > 0) {
    const trimmedCode = customCode.trim().toUpperCase();
    const existingStudentWithCode = await studentRepository.findStudentByCode(trimmedCode);
    if (existingStudentWithCode) {
      const error = new Error(`Student code "${trimmedCode}" is already taken`);
      error.statusCode = 409;
      throw error;
    }
    finalStudentCode = trimmedCode;
  } else {
    finalStudentCode = await generateStudentCode();
  }

  // 10. Prepare payloads
  const userData = {
    fullName: normalizedFullName,
    email: normalizedEmail,
    phone: normalizedPhone,
    passwordHash,
    role: "STUDENT",
    status: "ACTIVE",
  };

  // Determine if this registration is manual admin creation or self-registration
  const registrationSource =
    inputData.registrationSource ||
    (options.isAdmin ? "ADMIN_MANUAL" : "SELF_REGISTERED");

  const studentData = {
    studentCode: finalStudentCode,
    dob: parsedDob,
    address: normalizedAddress,
    registrationSource,
  };

  let enrollmentData = null;
  let enrolledBatch = null;
  if (batchId && Number(batchId) > 0) {
    const existingBatch = await studentRepository.findBatchById(Number(batchId));
    if (existingBatch) {
      enrollmentData = { batchId: Number(batchId), team: normalizedTeam };
      enrolledBatch = existingBatch;
    }
  } else if (courseId && Number(courseId) > 0) {
    const existingCourse = await prisma.course.findUnique({
      where: { courseId: Number(courseId) },
    });
    if (existingCourse) {
      enrollmentData = {
        courseId: Number(courseId),
        startDate: startDate || null,
        endDate: endDate || null,
        enrollmentType: enrollmentType || "INDIVIDUAL",
        team: normalizedTeam,
      };
    } else {
      console.warn(`[StudentService] Course with ID ${courseId} not found in database. Creating student without course batch.`);
    }
  }

  // 10a. What the course costs this student: the main price for their team, or the
  // limited-time offer price while one is running. Saved on the enrollment as a snapshot.
  let priceQuote = null;
  if (enrollmentData) {
    const enrolledCourseId = enrolledBatch ? enrolledBatch.courseId : enrollmentData.courseId;
    priceQuote = await coursePriceService.quoteForEnrollment({ courseId: enrolledCourseId, team: normalizedTeam });
    enrollmentData.priceSnapshot = priceQuote.fields;
  }

  // 10b. The payment plan chosen on the form. It is checked here, before anything is
  // written, and saved together with the enrollment below.
  let paymentData = null;
  let paymentPlanOutcome = null;
  if (inputData.paymentPlan !== undefined && inputData.paymentPlan !== null) {
    // The course being billed: the batch's course, or (individual access, no batch yet) the course chosen
    let billedCourse = enrolledBatch ? { courseId: enrolledBatch.courseId, price: enrolledBatch.course.price } : null;
    if (!billedCourse && enrollmentData && enrollmentData.courseId) {
      billedCourse = await prisma.course.findUnique({
        where: { courseId: enrollmentData.courseId },
        select: { courseId: true, price: true },
      });
    }
    // Bill the team's price (or the running offer price) rather than the single legacy price
    if (billedCourse && priceQuote && priceQuote.price !== null && priceQuote.price !== undefined) {
      billedCourse = { ...billedCourse, price: priceQuote.price };
    }

    if (!billedCourse) {
      paymentPlanOutcome = {
        saved: false,
        reason: "The student was not enrolled in a course, and a payment plan belongs to an enrollment",
      };
    } else {
      const plan = buildRegistrationPlan(inputData.paymentPlan, billedCourse.price, new Date(), {
        allowSpecialTerms: Boolean(options.isAdmin),
      });
      if (plan) {
        paymentData = {
          ...plan,
          courseId: billedCourse.courseId,
          updateCoursePrice:
            Boolean(options.isAdmin) && inputData.paymentPlan.type === "CUSTOM" && inputData.paymentPlan.applyScope === "COURSE",
        };
      } else {
        paymentPlanOutcome = { saved: false, reason: "This course has no fee, so there is nothing to bill" };
      }
    }
  }

  // 11. Create User, Student, enrollment and payment schedule atomically
  const { user, student, enrollment, installmentCount } = await studentRepository.createStudentWithUser({
    userData,
    studentData,
    enrollmentData,
    paymentData,
  });

  if (paymentData) {
    paymentPlanOutcome = {
      saved: true,
      planName: paymentData.planName,
      installments: installmentCount,
      totalAmount: paymentData.totalAmount,
      firstDueDate: paymentData.installments[0].dueDate,
    };
  }

  // 12. Generate access token
  const tokenPayload = {
    userId: user.userId,
    email: user.email,
    role: user.role,
    studentId: student.studentId,
  };
  const accessToken = createToken(tokenPayload);

  // 13. Dispatch welcome onboarding email with login credentials
  // For ADMIN_MANUAL additions, dispatch immediately.
  // For SELF_REGISTERED candidates, the email is dispatched once payment is confirmed.
  let emailDelivery = { sent: false };
  if (registrationSource !== "SELF_REGISTERED") {
    try {
      emailDelivery = await emailService.sendStudentWelcomeEmail({
        to: user.email,
        fullName: user.fullName,
        studentCode: student.studentCode,
        initialPassword: password,
        courseName: enrollment?.batch?.course?.courseName || undefined,
        batchName: enrollment?.batch?.batchName || undefined,
        whatsappUrl: enrollment?.batch?.whatsappGroupUrl || undefined,
      });
    } catch (emailErr) {
      console.error("[StudentService] Error triggering student welcome email:", emailErr.message);
    }
  }

  // 14. Return sanitized response
  return {
    user: {
      userId: user.userId,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      role: user.role,
      status: user.status,
      createdAt: user.createdAt,
    },
    student: {
      studentId: student.studentId,
      studentCode: student.studentCode,
      dob: student.dob,
      address: student.address,
      registrationSource: student.registrationSource,
    },
    accessToken,
    emailDelivery,
    ...(paymentPlanOutcome ? { paymentPlan: paymentPlanOutcome } : {}),
  };
}

/**
 * Get paginated, searched, and filtered list of students
 * @param {object} queryParams
 * @returns {Promise<object>}
 */
async function getStudents(queryParams = {}) {
  const {
    search,
    status,
    batchId,
    excludeBatchId,
    courseId,
    registrationSource,
    page = 1,
    limit = 10,
    sortBy = "createdAt",
    sortOrder = "desc",
  } = queryParams;

  // 1. Sanitize pagination parameters
  const parsedPage = Math.max(1, parseInt(page, 10) || 1);
  const parsedLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
  const skip = (parsedPage - 1) * parsedLimit;

  // 2. Build where clause
  const where = {};

  // Search filter (fullName, email, phone, studentCode)
  if (search && typeof search === "string" && search.trim().length > 0) {
    const term = search.trim();
    where.OR = [
      { studentCode: { contains: term, mode: "insensitive" } },
      { user: { fullName: { contains: term, mode: "insensitive" } } },
      { user: { email: { contains: term, mode: "insensitive" } } },
      { user: { phone: { contains: term, mode: "insensitive" } } },
    ];
  }

  // User status filter
  if (status && typeof status === "string") {
    const upperStatus = status.trim().toUpperCase();
    if (ALLOWED_USER_STATUSES.includes(upperStatus)) {
      where.user = {
        ...(where.user || {}),
        status: upperStatus,
      };
    } else {
      const error = new Error(`Invalid status filter. Allowed values: ${ALLOWED_USER_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
  }

  // Batch ID filter
  if (batchId !== undefined && batchId !== null && batchId !== "") {
    const parsedBatchId = parseInt(batchId, 10);
    if (isNaN(parsedBatchId) || parsedBatchId <= 0) {
      const error = new Error("batchId must be a valid positive integer");
      error.statusCode = 400;
      throw error;
    }
    where.enrollments = {
      some: {
        batchId: parsedBatchId,
      },
    };
  }

  // Students NOT yet in this batch (the "assign student to batch" picker). A student can be enrolled in a
  // batch only once, whatever the status of that enrollment, so any enrollment row for the batch rules them out.
  if (excludeBatchId !== undefined && excludeBatchId !== null && excludeBatchId !== "") {
    const parsedExcludeBatchId = parseInt(excludeBatchId, 10);
    if (isNaN(parsedExcludeBatchId) || parsedExcludeBatchId <= 0) {
      const error = new Error("excludeBatchId must be a valid positive integer");
      error.statusCode = 400;
      throw error;
    }
    where.AND = [...(where.AND || []), { enrollments: { none: { batchId: parsedExcludeBatchId } } }];
  }

  // Course ID filter
  if (courseId !== undefined && courseId !== null && courseId !== "") {
    const parsedCourseId = parseInt(courseId, 10);
    if (isNaN(parsedCourseId) || parsedCourseId <= 0) {
      const error = new Error("courseId must be a valid positive integer");
      error.statusCode = 400;
      throw error;
    }
    where.enrollments = {
      ...(where.enrollments || {}),
      some: {
        ...(where.enrollments?.some || {}),
        batch: {
          courseId: parsedCourseId,
        },
      },
    };
  }

  // Registration source filter (SELF_REGISTERED vs ADMIN_MANUAL)
  if (registrationSource && typeof registrationSource === "string" && registrationSource.trim().length > 0) {
    where.registrationSource = registrationSource.trim().toUpperCase();
  }

  // 3. Build sorting
  const normalizedSortBy = ALLOWED_SORT_FIELDS.includes(sortBy) ? sortBy : "createdAt";
  const normalizedSortOrder = ALLOWED_SORT_ORDERS.includes(sortOrder?.toLowerCase()) ? sortOrder.toLowerCase() : "desc";

  let orderBy;
  if (normalizedSortBy === "studentCode") {
    orderBy = { studentCode: normalizedSortOrder };
  } else {
    orderBy = { user: { [normalizedSortBy]: normalizedSortOrder } };
  }

  // 4. Concurrently fetch students and count total matching
  const [students, total] = await Promise.all([
    studentRepository.findStudents({ where, skip, take: parsedLimit, orderBy }),
    studentRepository.countStudents({ where }),
  ]);

  const totalPages = Math.ceil(total / parsedLimit);

  return {
    students,
    pagination: {
      total,
      page: parsedPage,
      limit: parsedLimit,
      totalPages,
      hasNextPage: parsedPage < totalPages,
      hasPrevPage: parsedPage > 1,
    },
  };
}

/**
 * Get detailed student profile by ID
 * @param {string|number} idParam
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function getStudentById(idParam, requestingUser) {
  const studentId = parseInt(idParam, 10);
  if (isNaN(studentId) || studentId <= 0) {
    const error = new Error("Invalid student ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const student = await studentRepository.findStudentById(studentId);
  if (!student) {
    const error = new Error("Student not found");
    error.statusCode = 404;
    throw error;
  }

  // Authorization: Student can only view their own profile; Admin/Instructor can view any
  if (
    requestingUser &&
    requestingUser.role === "STUDENT" &&
    requestingUser.studentId !== student.studentId &&
    requestingUser.userId !== student.userId
  ) {
    const error = new Error("Access denied: You can only view your own student profile");
    error.statusCode = 403;
    throw error;
  }

  // What each enrollment's course costs this student: the offer price they registered at (when it
  // still applies), else the main price for their team, else the course price. The same rule the
  // payment flow uses, so the balance shown is the balance they can pay.
  const withPrice = {
    ...student,
    enrollments: (student.enrollments || []).map((enrollment) => {
      const due = coursePriceService.priceDue(enrollment);
      return { ...enrollment, priceDue: due.amount, priceSource: due.source };
    }),
  };

  // The note on a payment extension is for admins only
  if (requestingUser && requestingUser.role === "STUDENT") {
    return {
      ...withPrice,
      enrollments: withPrice.enrollments.map((enrollment) => ({
        ...enrollment,
        paymentInstallments: (enrollment.paymentInstallments || []).map(({ extensionNote, ...rest }) => rest),
      })),
    };
  }

  return withPrice;
}

/**
 * Update student profile data and linked user record
 * @param {string|number} idParam
 * @param {object} inputData
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function updateStudent(idParam, inputData, requestingUser) {
  const studentId = parseInt(idParam, 10);
  if (isNaN(studentId) || studentId <= 0) {
    const error = new Error("Invalid student ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  if (!inputData || typeof inputData !== "object") {
    const error = new Error("Request body is required");
    error.statusCode = 400;
    throw error;
  }

  const existingStudent = await studentRepository.findStudentById(studentId);
  if (!existingStudent) {
    const error = new Error("Student not found");
    error.statusCode = 404;
    throw error;
  }

  // Authorization: Student can only update their own profile; Admin can update any; Instructor cannot modify
  if (!requestingUser) {
    const error = new Error("Authentication required");
    error.statusCode = 401;
    throw error;
  }

  if (requestingUser.role === "STUDENT") {
    if (
      requestingUser.studentId !== existingStudent.studentId &&
      requestingUser.userId !== existingStudent.userId
    ) {
      const error = new Error("Access denied: You can only update your own student profile");
      error.statusCode = 403;
      throw error;
    }
  } else if (requestingUser.role === "INSTRUCTOR") {
    const error = new Error("Access denied: Instructors are not permitted to modify student accounts");
    error.statusCode = 403;
    throw error;
  } else if (requestingUser.role !== "ADMIN") {
    const error = new Error("Access denied: Insufficient permissions");
    error.statusCode = 403;
    throw error;
  }

  const { fullName, email, password, phone, profileImage, status, dob, address } = inputData;
  const userData = {};
  const studentData = {};

  // 1. Full name
  if (fullName !== undefined) {
    if (typeof fullName !== "string" || fullName.trim().length < 2) {
      const error = new Error("Full name must be at least 2 characters long");
      error.statusCode = 400;
      throw error;
    }
    userData.fullName = fullName.trim();
  }

  // 2. Email update
  const previousEmail = existingStudent.user?.email;
  let isEmailChanged = false;
  let updatedNewEmail = null;

  if (email !== undefined) {
    if (typeof email !== "string" || !EMAIL_REGEX.test(email.trim())) {
      const error = new Error("A valid email address is required");
      error.statusCode = 400;
      throw error;
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (normalizedEmail !== previousEmail?.toLowerCase()) {
      const duplicateUser = await studentRepository.findUserByEmail(normalizedEmail);
      if (duplicateUser && duplicateUser.userId !== existingStudent.userId) {
        const error = new Error("An account with this email address already exists");
        error.statusCode = 409;
        throw error;
      }
      userData.email = normalizedEmail;
      isEmailChanged = true;
      updatedNewEmail = normalizedEmail;
    }
  }

  // 3. Password update
  if (password !== undefined) {
    if (typeof password !== "string" || password.length < 8) {
      const error = new Error("Password must be at least 8 characters long");
      error.statusCode = 400;
      throw error;
    }
    userData.passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
  }

  // 4. Phone
  if (phone !== undefined) {
    userData.phone = typeof phone === "string" && phone.trim().length > 0 ? phone.trim() : null;
  }

  // 5. Profile Image
  if (profileImage !== undefined) {
    userData.profileImage = typeof profileImage === "string" && profileImage.trim().length > 0 ? profileImage.trim() : null;
  }

  // 6. Status update (Admin only)
  if (status !== undefined) {
    if (requestingUser.role !== "ADMIN") {
      const error = new Error("Access denied: Only administrators can modify account status");
      error.statusCode = 403;
      throw error;
    }
    const upperStatus = typeof status === "string" ? status.trim().toUpperCase() : "";
    if (!ALLOWED_USER_STATUSES.includes(upperStatus)) {
      const error = new Error(`Invalid status. Allowed values: ${ALLOWED_USER_STATUSES.join(", ")}`);
      error.statusCode = 400;
      throw error;
    }
    userData.status = upperStatus;
  }

  // 7. DOB
  if (dob !== undefined) {
    if (dob === null || dob === "") {
      studentData.dob = null;
    } else {
      const dateObj = new Date(dob);
      if (isNaN(dateObj.getTime())) {
        const error = new Error("Invalid date of birth format. Please provide a valid date");
        error.statusCode = 400;
        throw error;
      }
      studentData.dob = dateObj;
    }
  }

  // 8. Address
  if (address !== undefined) {
    studentData.address = typeof address === "string" && address.trim().length > 0 ? address.trim() : null;
  }

  const updatedStudent = await studentRepository.updateStudent({
    studentId,
    userId: existingStudent.userId,
    userData,
    studentData,
  });

  // If email was changed, dispatch dual notifications (to old email for security, to new email for login credentials confirmation)
  if (isEmailChanged && previousEmail && updatedNewEmail) {
    const studentFullName = userData.fullName || existingStudent.user?.fullName || "Candidate";
    const studentCode = existingStudent.studentCode || `STU-${studentId}`;

    Promise.all([
      emailService.sendStudentEmailChangedNotificationToOldEmail({
        oldEmail: previousEmail,
        newEmail: updatedNewEmail,
        fullName: studentFullName,
        studentCode,
      }),
      emailService.sendStudentEmailChangedNotificationToNewEmail({
        newEmail: updatedNewEmail,
        oldEmail: previousEmail,
        fullName: studentFullName,
        studentCode,
      }),
    ]).catch((err) => {
      console.error(`[StudentService] ⚠️ Error sending email change notifications:`, err.message);
    });
  }

  return updatedStudent;
}

/**
 * Delete a student record and associated user account
 * @param {string|number} idParam
 * @returns {Promise<object>}
 */
async function deleteStudent(idParam) {
  const studentId = parseInt(idParam, 10);
  if (isNaN(studentId) || studentId <= 0) {
    const error = new Error("Invalid student ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const existingStudent = await studentRepository.findStudentById(studentId);
  if (!existingStudent) {
    const error = new Error("Student not found");
    error.statusCode = 404;
    throw error;
  }

  await studentRepository.deleteStudentById(studentId, existingStudent.userId);

  return {
    studentId: existingStudent.studentId,
    studentCode: existingStudent.studentCode,
    fullName: existingStudent.user?.fullName,
    email: existingStudent.user?.email,
  };
}

/**
 * Bulk delete multiple students
 * @param {number[]} studentIds
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function bulkDeleteStudents(studentIds, requestingUser) {
  if (requestingUser.role !== "ADMIN") {
    const error = new Error("Access denied: Only administrators can delete students");
    error.statusCode = 403;
    throw error;
  }

  if (!Array.isArray(studentIds) || studentIds.length === 0) {
    const error = new Error("studentIds must be a non-empty array of IDs");
    error.statusCode = 400;
    throw error;
  }

  const sanitizedIds = studentIds
    .map((id) => parseInt(id, 10))
    .filter((id) => !isNaN(id) && id > 0);

  if (sanitizedIds.length === 0) {
    const error = new Error("No valid student IDs provided");
    error.statusCode = 400;
    throw error;
  }

  return await studentRepository.bulkDeleteStudents(sanitizedIds);
}

/**
 * Bulk update account status for multiple students
 * @param {number[]} studentIds
 * @param {string} status
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function bulkUpdateStudentStatus(studentIds, status, requestingUser) {
  if (requestingUser.role !== "ADMIN") {
    const error = new Error("Access denied: Only administrators can update student status");
    error.statusCode = 403;
    throw error;
  }

  if (!Array.isArray(studentIds) || studentIds.length === 0) {
    const error = new Error("studentIds must be a non-empty array of IDs");
    error.statusCode = 400;
    throw error;
  }

  const upperStatus = typeof status === "string" ? status.trim().toUpperCase() : "";
  if (!ALLOWED_USER_STATUSES.includes(upperStatus)) {
    const error = new Error(`Invalid status. Allowed values: ${ALLOWED_USER_STATUSES.join(", ")}`);
    error.statusCode = 400;
    throw error;
  }

  const sanitizedIds = studentIds
    .map((id) => parseInt(id, 10))
    .filter((id) => !isNaN(id) && id > 0);

  if (sanitizedIds.length === 0) {
    const error = new Error("No valid student IDs provided");
    error.statusCode = 400;
    throw error;
  }

  return await studentRepository.bulkUpdateStudentStatus(sanitizedIds, upperStatus);
}

/**
 * Assign an individual student to a course batch
 * @param {string|number} idParam
 * @param {object} payload
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function assignStudentToBatch(idParam, payload, requestingUser) {
  const studentId = parseInt(idParam, 10);
  if (isNaN(studentId) || studentId <= 0) {
    const error = new Error("Invalid student ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const batchId = parseInt(payload.batchId, 10);
  if (isNaN(batchId) || batchId <= 0) {
    const error = new Error("Invalid batch ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  // 1. Verify student exists and is active
  const student = await studentRepository.findStudentById(studentId);
  if (!student) {
    const error = new Error("Student not found");
    error.statusCode = 404;
    throw error;
  }

  if (student.user?.status !== "ACTIVE") {
    const error = new Error(`Cannot assign batch to student with account status: ${student.user?.status || "UNKNOWN"}`);
    error.statusCode = 400;
    throw error;
  }

  // 2. Verify batch exists and is active/open
  const batch = await studentRepository.findBatchById(batchId);
  if (!batch) {
    const error = new Error("Batch not found");
    error.statusCode = 404;
    throw error;
  }

  if (batch.status !== "ACTIVE") {
    const error = new Error(`Cannot enroll into batch with status: ${batch.status}`);
    error.statusCode = 400;
    throw error;
  }

  if (batch.accessStatus !== "OPEN") {
    const error = new Error("Cannot enroll into batch whose registration access is CLOSED");
    error.statusCode = 400;
    throw error;
  }

  // 3. Verify batch capacity
  const currentEnrollmentCount = await studentRepository.countBatchEnrollments(batchId, ["ACTIVE", "SUSPENDED"]);
  if (currentEnrollmentCount >= batch.capacity) {
    const error = new Error(`Batch capacity of ${batch.capacity} students has been reached`);
    error.statusCode = 400;
    throw error;
  }

  // 4. Check for duplicate enrollment
  const existingEnrollment = await studentRepository.findEnrollment(studentId, batchId);
  if (existingEnrollment) {
    const error = new Error("Student is already enrolled in this batch");
    error.statusCode = 409;
    throw error;
  }

  // 5. Create enrollment
  const accessStatus = payload.accessStatus || "OPEN";
  const status = payload.status || "ACTIVE";
  const team = payload.team || DEFAULT_STUDENT_TEAM;
  const { fields: priceSnapshot } = await coursePriceService.quoteForEnrollment({ courseId: batch.courseId, team });

  const enrollment = await studentRepository.createEnrollment({
    studentId,
    batchId,
    accessStatus,
    status,
    team,
    priceSnapshot,
  });

  return enrollment;
}

/**
 * Bulk assign multiple students to a batch
 * @param {object} payload
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function bulkAssignStudentsToBatch(payload, requestingUser) {
  const batchId = parseInt(payload.batchId, 10);
  if (isNaN(batchId) || batchId <= 0) {
    const error = new Error("Invalid batch ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const rawStudentIds = Array.isArray(payload.studentIds) ? payload.studentIds : [];
  const uniqueStudentIds = [...new Set(rawStudentIds.map((id) => parseInt(id, 10)).filter((id) => !isNaN(id) && id > 0))];

  if (uniqueStudentIds.length === 0) {
    const error = new Error("studentIds must contain at least one valid positive integer");
    error.statusCode = 400;
    throw error;
  }

  // 1. Verify batch exists and is active/open
  const batch = await studentRepository.findBatchById(batchId);
  if (!batch) {
    const error = new Error("Batch not found");
    error.statusCode = 404;
    throw error;
  }

  if (batch.status !== "ACTIVE") {
    const error = new Error(`Cannot enroll into batch with status: ${batch.status}`);
    error.statusCode = 400;
    throw error;
  }

  if (batch.accessStatus !== "OPEN") {
    const error = new Error("Cannot enroll into batch whose registration access is CLOSED");
    error.statusCode = 400;
    throw error;
  }

  // 2. Verify all students exist and are active
  const students = await studentRepository.findStudentsByIds(uniqueStudentIds);
  const foundStudentIds = new Set(students.map((s) => s.studentId));
  const missingStudentIds = uniqueStudentIds.filter((id) => !foundStudentIds.has(id));

  if (missingStudentIds.length > 0) {
    const error = new Error(`Students not found for IDs: ${missingStudentIds.join(", ")}`);
    error.statusCode = 404;
    throw error;
  }

  const inactiveStudents = students.filter((s) => s.user?.status !== "ACTIVE");
  if (inactiveStudents.length > 0) {
    const inactiveIds = inactiveStudents.map((s) => s.studentId);
    const error = new Error(`Cannot enroll students with inactive account status. Student IDs: ${inactiveIds.join(", ")}`);
    error.statusCode = 400;
    throw error;
  }

  // 3. Filter out students already enrolled in this batch
  const existingEnrollments = await Promise.all(
    uniqueStudentIds.map(async (sId) => {
      const enrollment = await studentRepository.findEnrollment(sId, batchId);
      return enrollment ? sId : null;
    })
  );
  const alreadyEnrolledSet = new Set(existingEnrollments.filter(Boolean));
  const eligibleStudentIds = uniqueStudentIds.filter((id) => !alreadyEnrolledSet.has(id));

  if (eligibleStudentIds.length === 0) {
    const error = new Error("All specified students are already enrolled in this batch");
    error.statusCode = 409;
    throw error;
  }

  // 4. Verify capacity can accommodate eligible students
  const currentEnrollmentCount = await studentRepository.countBatchEnrollments(batchId, ["ACTIVE", "SUSPENDED"]);
  const availableSlots = batch.capacity - currentEnrollmentCount;

  if (eligibleStudentIds.length > availableSlots) {
    const error = new Error(
      `Cannot enroll ${eligibleStudentIds.length} students. Only ${availableSlots} slots remaining in batch capacity (${batch.capacity}).`
    );
    error.statusCode = 400;
    throw error;
  }

  // 5. Create bulk enrollments
  const accessStatus = payload.accessStatus || "OPEN";
  const status = payload.status || "ACTIVE";

  const team = payload.team || DEFAULT_STUDENT_TEAM;
  // Every student joins the same team at the same moment, so one quote prices them all
  const { fields: priceSnapshot } = await coursePriceService.quoteForEnrollment({ courseId: batch.courseId, team });
  const enrollmentsData = eligibleStudentIds.map((studentId) => ({
    studentId,
    batchId,
    accessStatus,
    status,
    team,
    ...priceSnapshot,
  }));

  const createdEnrollments = await studentRepository.createBulkEnrollments({ enrollmentsData });

  return {
    batch: {
      batchId: batch.batchId,
      batchName: batch.batchName,
      capacity: batch.capacity,
    },
    totalRequested: uniqueStudentIds.length,
    totalAssigned: createdEnrollments.length,
    alreadyEnrolledCount: alreadyEnrolledSet.size,
    enrollments: createdEnrollments,
  };
}

/**
 * Get all batch enrollments for a student
 * @param {string|number} idParam
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function getStudentBatches(idParam, requestingUser) {
  const studentId = parseInt(idParam, 10);
  if (isNaN(studentId) || studentId <= 0) {
    const error = new Error("Invalid student ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const student = await studentRepository.findStudentById(studentId);
  if (!student) {
    const error = new Error("Student not found");
    error.statusCode = 404;
    throw error;
  }

  // RBAC Guard: Student can only view their own batches; Admin/Instructor can view any
  if (
    requestingUser &&
    requestingUser.role === "STUDENT" &&
    requestingUser.studentId !== student.studentId &&
    requestingUser.userId !== student.userId
  ) {
    const error = new Error("Access denied: You can only view your own batch assignments");
    error.statusCode = 403;
    throw error;
  }

  const enrollments = await studentRepository.findStudentEnrollments(studentId);

  return {
    student: {
      studentId: student.studentId,
      studentCode: student.studentCode,
      fullName: student.user?.fullName,
      email: student.user?.email,
    },
    totalBatches: enrollments.length,
    enrollments,
  };
}

/**
 * Update accessStatus (give/block LMS access) or status for a student's batch enrollment
 * @param {string|number} idParam
 * @param {string|number} batchIdParam
 * @param {object} payload
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function updateStudentBatchEnrollment(idParam, batchIdParam, payload, requestingUser) {
  const studentId = parseInt(idParam, 10);
  if (isNaN(studentId) || studentId <= 0) {
    const error = new Error("Invalid student ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const batchId = parseInt(batchIdParam, 10);
  if (isNaN(batchId) || batchId <= 0) {
    const error = new Error("Invalid batch ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const existingEnrollment = await studentRepository.findEnrollment(studentId, batchId);
  if (!existingEnrollment) {
    const error = new Error("Enrollment record not found for this student and batch");
    error.statusCode = 404;
    throw error;
  }

  const updateData = {};
  if (payload.team !== undefined && payload.team !== null && payload.team !== "") {
    updateData.team = payload.team;
  }
  if (payload.accessStatus !== undefined) {
    updateData.accessStatus = payload.accessStatus;
  }
  if (payload.status !== undefined) {
    updateData.status = payload.status;
  }

  const updatedEnrollment = await studentRepository.updateEnrollment(studentId, batchId, updateData);
  return updatedEnrollment;
}

/**
 * Unenroll/remove a student from a batch
 * @param {string|number} idParam
 * @param {string|number} batchIdParam
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function removeStudentFromBatch(idParam, batchIdParam, requestingUser) {
  const studentId = parseInt(idParam, 10);
  if (isNaN(studentId) || studentId <= 0) {
    const error = new Error("Invalid student ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const batchId = parseInt(batchIdParam, 10);
  if (isNaN(batchId) || batchId <= 0) {
    const error = new Error("Invalid batch ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const existingEnrollment = await studentRepository.findEnrollment(studentId, batchId);
  if (!existingEnrollment) {
    const error = new Error("Enrollment record not found for this student and batch");
    error.statusCode = 404;
    throw error;
  }

  await studentRepository.deleteEnrollment(studentId, batchId);

  return {
    studentId,
    batchId,
    studentCode: existingEnrollment.student?.studentCode,
    fullName: existingEnrollment.student?.user?.fullName,
    batchName: existingEnrollment.batch?.batchName,
  };
}

/**
 * Transfer a student from one course batch to another
 * @param {string|number} idParam
 * @param {object} payload
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function transferStudentBatch(idParam, payload, requestingUser) {
  const studentId = parseInt(idParam, 10);
  if (isNaN(studentId) || studentId <= 0) {
    const error = new Error("Invalid student ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const fromBatchId = parseInt(payload.fromBatchId, 10);
  const toBatchId = parseInt(payload.toBatchId, 10);

  if (isNaN(fromBatchId) || fromBatchId <= 0) {
    const error = new Error("Invalid source batch ID (fromBatchId). Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  if (isNaN(toBatchId) || toBatchId <= 0) {
    const error = new Error("Invalid target batch ID (toBatchId). Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  if (fromBatchId === toBatchId) {
    const error = new Error("Target batch (toBatchId) cannot be the same as source batch (fromBatchId)");
    error.statusCode = 400;
    throw error;
  }

  // 1. Verify student exists and is active
  const student = await studentRepository.findStudentById(studentId);
  if (!student) {
    const error = new Error("Student not found");
    error.statusCode = 404;
    throw error;
  }

  if (student.user?.status !== "ACTIVE") {
    const error = new Error(`Cannot transfer student with account status: ${student.user?.status || "UNKNOWN"}`);
    error.statusCode = 400;
    throw error;
  }

  // 2. Verify source enrollment exists
  const sourceEnrollment = await studentRepository.findEnrollment(studentId, fromBatchId);
  if (!sourceEnrollment) {
    const error = new Error("Student is not currently enrolled in the source batch");
    error.statusCode = 404;
    throw error;
  }

  // 3. Verify target batch exists, is active, and is open
  const targetBatch = await studentRepository.findBatchById(toBatchId);
  if (!targetBatch) {
    const error = new Error("Target batch not found");
    error.statusCode = 404;
    throw error;
  }

  if (targetBatch.status !== "ACTIVE") {
    const error = new Error(`Cannot transfer into target batch with status: ${targetBatch.status}`);
    error.statusCode = 400;
    throw error;
  }

  if (targetBatch.accessStatus !== "OPEN") {
    const error = new Error("Cannot transfer into target batch whose registration access is CLOSED");
    error.statusCode = 400;
    throw error;
  }

  // 4. Check if student is already enrolled in target batch
  const existingTargetEnrollment = await studentRepository.findEnrollment(studentId, toBatchId);
  if (existingTargetEnrollment) {
    const error = new Error("Student is already enrolled in the target batch");
    error.statusCode = 409;
    throw error;
  }

  // 5. Verify target batch capacity
  const currentTargetEnrollments = await studentRepository.countBatchEnrollments(toBatchId, ["ACTIVE", "SUSPENDED"]);
  if (currentTargetEnrollments >= targetBatch.capacity) {
    const error = new Error(`Target batch capacity of ${targetBatch.capacity} students has been reached`);
    error.statusCode = 400;
    throw error;
  }

  // 6. Execute atomic batch transfer
  const updatedEnrollment = await studentRepository.transferStudentBatch({
    studentId,
    fromBatchId,
    toBatchId,
  });

  return {
    student: {
      studentId: student.studentId,
      studentCode: student.studentCode,
      fullName: student.user?.fullName,
      email: student.user?.email,
    },
    transferredFrom: {
      batchId: sourceEnrollment.batch?.batchId,
      batchName: sourceEnrollment.batch?.batchName,
    },
    transferredTo: {
      batchId: targetBatch.batchId,
      batchName: targetBatch.batchName,
      capacity: targetBatch.capacity,
    },
    reason: payload.reason || null,
    enrollment: updatedEnrollment,
  };
}

/**
 * Formal unenrollment of a student with reason and status change or drop
 * @param {string|number} idParam
 * @param {string|number} batchIdParam
 * @param {object} payload
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function unenrollStudentFromBatch(idParam, batchIdParam, payload, requestingUser) {
  const studentId = parseInt(idParam, 10);
  if (isNaN(studentId) || studentId <= 0) {
    const error = new Error("Invalid student ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const batchId = parseInt(batchIdParam, 10);
  if (isNaN(batchId) || batchId <= 0) {
    const error = new Error("Invalid batch ID. Must be a positive integer");
    error.statusCode = 400;
    throw error;
  }

  const existingEnrollment = await studentRepository.findEnrollment(studentId, batchId);
  if (!existingEnrollment) {
    const error = new Error("Enrollment record not found for this student and batch");
    error.statusCode = 404;
    throw error;
  }

  const action = (payload?.action || "DELETE").toUpperCase();
  const reason = payload?.reason || null;

  if (action === "SUSPEND") {
    const updated = await studentRepository.updateEnrollment(studentId, batchId, { status: "SUSPENDED" });
    return {
      studentId,
      batchId,
      studentCode: existingEnrollment.student?.studentCode,
      fullName: existingEnrollment.student?.user?.fullName,
      batchName: existingEnrollment.batch?.batchName,
      actionTaken: "SUSPENDED",
      reason,
      enrollment: updated,
    };
  }

  if (action === "COMPLETE") {
    const updated = await studentRepository.updateEnrollment(studentId, batchId, { status: "COMPLETED" });
    return {
      studentId,
      batchId,
      studentCode: existingEnrollment.student?.studentCode,
      fullName: existingEnrollment.student?.user?.fullName,
      batchName: existingEnrollment.batch?.batchName,
      actionTaken: "COMPLETED",
      reason,
      enrollment: updated,
    };
  }

  return {
    studentId,
    batchId,
    studentCode: existingEnrollment.student?.studentCode,
    fullName: existingEnrollment.student?.user?.fullName,
    batchName: existingEnrollment.batch?.batchName,
    actionTaken: "DELETED",
    reason,
  };
}

/**
 * Retrieve comprehensive dashboard payload for an authenticated student
 * @param {object} requestingUser
 * @param {number|string} [queryStudentId]
 * @returns {Promise<object>}
 */
async function getStudentDashboard(requestingUser, queryStudentId) {
  if (!requestingUser) {
    const error = new Error("Authentication required");
    error.statusCode = 401;
    throw error;
  }

  let studentId = requestingUser.studentId;
  let userId = requestingUser.userId;

  // If studentId is not on JWT token (e.g. legacy token), lookup student record by userId
  if (!studentId && requestingUser.role === "STUDENT") {
    const studentRecord = await prisma.student.findUnique({
      where: { userId: requestingUser.userId },
    });
    if (studentRecord) {
      studentId = studentRecord.studentId;
    }
  }

  // If ADMIN is requesting for a specific student or fallback
  if (requestingUser.role === "ADMIN") {
    if (queryStudentId) {
      studentId = parseInt(queryStudentId, 10);
      const studentRec = await prisma.student.findUnique({
        where: { studentId },
        select: { userId: true },
      });
      if (studentRec) {
        userId = studentRec.userId;
      }
    } else if (!studentId) {
      const firstStudent = await prisma.student.findFirst({
        orderBy: { studentId: "asc" },
        select: { studentId: true, userId: true },
      });
      if (firstStudent) {
        studentId = firstStudent.studentId;
        userId = firstStudent.userId;
      }
    }
  }

  if (!studentId) {
    const error = new Error("Student profile not found for this user account.");
    error.statusCode = 404;
    throw error;
  }

  const rawData = await studentRepository.getStudentDashboardData(studentId, userId);
  if (!rawData || !rawData.student) {
    const error = new Error("Student profile data could not be retrieved.");
    error.statusCode = 404;
    throw error;
  }

  const {
    student,
    assignments = [],
    exams = [],
    attendanceSessions = [],
    notifications = [],
    unreadNotificationCount = 0,
    examAttempts = [],
    assignmentSubmissions = [],
  } = rawData;

  const now = new Date();
  const sevenDaysFromNow = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  // 1. Process Enrolled Courses & Progress
  const materialProgressMap = new Map();
  (student.materialProgress || []).forEach((mp) => {
    materialProgressMap.set(mp.materialId, mp);
  });

  const moduleProgressMap = new Map();
  (student.progress || []).forEach((sp) => {
    moduleProgressMap.set(sp.moduleId, sp);
  });

  let totalMaterialsAllCourses = 0;
  let completedMaterialsAllCourses = 0;

  const courses = (student.enrollments || []).map((enrollment) => {
    const batch = enrollment.batch || {};
    const course = batch.course || {};
    const materials = batch.lectureMaterials || [];
    const modules = course.modules || [];

    const totalMaterials = materials.length;
    let completedMaterials = 0;

    materials.forEach((mat) => {
      const progress = materialProgressMap.get(mat.materialId);
      if (progress && progress.isCompleted) {
        completedMaterials += 1;
      }
    });

    totalMaterialsAllCourses += totalMaterials;
    completedMaterialsAllCourses += completedMaterials;

    const progressPct = totalMaterials > 0
      ? Math.min(100, Math.round((completedMaterials / totalMaterials) * 100))
      : 0;

    // Find next recommended material or last accessed
    let nextMaterial = null;
    for (const mat of materials) {
      const p = materialProgressMap.get(mat.materialId);
      if (!p || !p.isCompleted) {
        const parentModule = modules.find((m) => m.moduleId === mat.moduleId);
        nextMaterial = {
          materialId: mat.materialId,
          title: mat.title,
          moduleName: parentModule ? parentModule.moduleName : "Course Material",
          durationSecs: mat.durationSecs || 0,
        };
        break;
      }
    }

    return {
      enrollmentId: enrollment.enrollmentId,
      accessStatus: enrollment.accessStatus,
      status: enrollment.status,
      enrolledAt: enrollment.enrolledAt,
      courseId: course.courseId,
      courseName: course.courseName || "Course",
      description: course.description || "",
      durationWeeks: course.durationWeeks || 0,
      price: course.price ? Number(course.price) : 0,
      isFree: Boolean(course.isFree),
      coverImageKey: course.coverImageKey || null,
      physicalVenue: course.physicalVenue || null,
      batchId: batch.batchId,
      batchName: batch.batchName || "Standard Batch",
      batchType: batch.batchType || "CORE_THEORY",
      startDate: batch.startDate,
      endDate: batch.endDate,
      totalMaterials,
      completedMaterials,
      progressPct,
      nextMaterial,
    };
  });

  // Overall learning progress
  const overallProgressPct = totalMaterialsAllCourses > 0
    ? Math.min(100, Math.round((completedMaterialsAllCourses / totalMaterialsAllCourses) * 100))
    : 0;

  // 2. Continue Learning Item
  let continueLearning = null;
  const sortedMaterialProgress = (student.materialProgress || []).filter((mp) => mp.material);
  if (sortedMaterialProgress.length > 0) {
    const latest = sortedMaterialProgress[0];
    const parentCourse = courses.find((c) => c.batchId === latest.material.batchId);
    continueLearning = {
      materialId: latest.material.materialId,
      materialTitle: latest.material.title,
      moduleId: latest.material.moduleId,
      moduleName: latest.material.module?.moduleName || "Current Module",
      courseId: parentCourse?.courseId,
      courseName: parentCourse?.courseName || "Course",
      batchName: parentCourse?.batchName || "",
      durationSecs: latest.material.durationSecs || 0,
      watchedSecs: latest.watchedSecs || 0,
      isCompleted: latest.isCompleted,
      lastAccessed: latest.updatedAt,
    };
  } else if (courses.length > 0 && courses[0].nextMaterial) {
    const firstCourse = courses[0];
    continueLearning = {
      materialId: firstCourse.nextMaterial.materialId,
      materialTitle: firstCourse.nextMaterial.title,
      moduleId: null,
      moduleName: firstCourse.nextMaterial.moduleName,
      courseId: firstCourse.courseId,
      courseName: firstCourse.courseName,
      batchName: firstCourse.batchName,
      durationSecs: firstCourse.nextMaterial.durationSecs,
      watchedSecs: 0,
      isCompleted: false,
      lastAccessed: null,
    };
  }

  // 3. Upcoming Assignments
  const upcomingAssignments = assignments
    .filter((a) => !a.deadlineAt || new Date(a.deadlineAt) >= new Date(now.getTime() - 24 * 60 * 60 * 1000))
    .slice(0, 5)
    .map((a) => {
      const sub = a.submissions && a.submissions[0];
      return {
        assignmentId: a.assignmentId,
        title: a.title,
        description: a.description,
        deadlineAt: a.deadlineAt,
        totalMarks: a.totalMarks,
        courseName: a.batch?.course?.courseName || "Course",
        batchName: a.batch?.batchName || "",
        moduleName: a.module?.moduleName || "",
        isSubmitted: Boolean(sub),
        submittedAt: sub ? sub.submittedAt : null,
        grade: sub ? sub.grade : null,
        submissionStatus: sub ? sub.status : "PENDING",
      };
    });

  // 4. Upcoming Exams
  const upcomingExams = exams
    .filter((e) => !e.endAt || new Date(e.endAt) >= now)
    .slice(0, 5)
    .map((e) => {
      const eligibility = e.examEligibilities && e.examEligibilities[0];
      const isEligible = eligibility ? eligibility.isEligible : true;
      const attempt = e.examAttempts && e.examAttempts[0];

      return {
        examId: e.examId,
        title: e.title,
        examType: e.examType,
        totalMarks: e.totalMarks,
        passMarks: e.passMarks,
        durationMins: e.durationMins,
        startAt: e.startAt,
        endAt: e.endAt,
        courseName: e.batch?.course?.courseName || "Course",
        batchName: e.batch?.batchName || "",
        moduleName: e.module?.moduleName || "",
        isEligible,
        attemptStatus: attempt ? attempt.status : "NOT_ATTEMPTED",
        score: attempt ? attempt.score : null,
      };
    });

  // 5. Payment Overview & Alerts
  let totalCourseAmount = 0;
  let totalPaidAmount = 0;
  const allInstallments = [];

  (student.enrollments || []).forEach((enrollment) => {
    // The student's agreed price (offer or team price); Course.price for older enrollments
    totalCourseAmount += coursePriceService.priceDue(enrollment).amount;

    (enrollment.payments || []).forEach((p) => {
      if (p.status === "SUCCESS") {
        totalPaidAmount += Number(p.amount);
      }
    });

    (enrollment.paymentInstallments || []).forEach((inst) => {
      allInstallments.push({
        installmentId: inst.installmentId,
        installmentNo: inst.installmentNo,
        dueDate: inst.dueDate,
        amountDue: Number(inst.amountDue),
        status: inst.status,
        planName: inst.plan?.planName || "Standard Plan",
        courseName: enrollment.batch?.course?.courseName || "Course",
      });
    });
  });

  const isSelfRegistered = student.registrationSource === "SELF_REGISTERED";
  const remainingAmount = isSelfRegistered ? 0 : Math.max(0, totalCourseAmount - totalPaidAmount);

  // Find next unpaid installment
  allInstallments.sort((a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime());
  const pendingInstallments = allInstallments.filter((i) => i.status !== "PAID");

  let nextInstallment = null;
  let paymentAlert = null;
  let overallPaymentStatus = "PAID";

  if (isSelfRegistered) {
    overallPaymentStatus = "PAID";
    nextInstallment = null;
    paymentAlert = null;
  } else if (pendingInstallments.length > 0) {
    const nextInst = pendingInstallments[0];
    const dueDateObj = new Date(nextInst.dueDate);
    const isOverdue = nextInst.status === "OVERDUE" || dueDateObj < now;
    const isDueSoon = !isOverdue && dueDateObj <= sevenDaysFromNow;

    nextInstallment = {
      installmentId: nextInst.installmentId,
      installmentNo: nextInst.installmentNo,
      dueDate: nextInst.dueDate,
      amountDue: nextInst.amountDue,
      status: isOverdue ? "OVERDUE" : nextInst.status,
      courseName: nextInst.courseName,
    };

    if (isOverdue) {
      overallPaymentStatus = "OVERDUE";
      paymentAlert = {
        type: "OVERDUE",
        message: `Your payment of Rs. ${nextInst.amountDue.toLocaleString()} was due on ${dueDateObj.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}.`,
        amount: nextInst.amountDue,
        dueDate: nextInst.dueDate,
      };
    } else if (isDueSoon) {
      overallPaymentStatus = "DUE_SOON";
      paymentAlert = {
        type: "DUE_SOON",
        message: `Your next installment of Rs. ${nextInst.amountDue.toLocaleString()} is due on ${dueDateObj.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}.`,
        amount: nextInst.amountDue,
        dueDate: nextInst.dueDate,
      };
    } else {
      overallPaymentStatus = "PENDING";
    }
  } else if (totalCourseAmount > 0 && remainingAmount === 0) {
    overallPaymentStatus = "PAID";
  } else if (totalCourseAmount === 0) {
    overallPaymentStatus = "NONE";
  }

  // 6. Attendance Summary
  const totalSessions = attendanceSessions.length;
  let attendedSessions = 0;
  attendanceSessions.forEach((s) => {
    const rec = s.attendanceRecords && s.attendanceRecords[0];
    if (rec && (rec.status === "PRESENT" || rec.status === "LATE")) {
      attendedSessions += 1;
    }
  });

  const attendanceRate = totalSessions > 0
    ? Math.round((attendedSessions / totalSessions) * 100)
    : 100;

  // 7. Recent Results
  const recentResults = [];
  examAttempts.forEach((attempt) => {
    const exam = attempt.exam || {};
    const passMarks = exam.passMarks || 0;
    const isPassed = attempt.score !== null && attempt.score >= passMarks;
    recentResults.push({
      id: `exam-${attempt.attemptId}`,
      type: "EXAM",
      title: exam.title || "Exam",
      courseName: exam.batch?.course?.courseName || "Course",
      score: attempt.score,
      totalMarks: exam.totalMarks,
      isPassed,
      status: attempt.status,
      date: attempt.submittedAt || attempt.startedAt,
    });
  });

  assignmentSubmissions.forEach((sub) => {
    const assignment = sub.assignment || {};
    recentResults.push({
      id: `assign-${sub.submissionId}`,
      type: "ASSIGNMENT",
      title: assignment.title || "Assignment Submission",
      courseName: assignment.batch?.course?.courseName || "Course",
      score: sub.grade,
      totalMarks: assignment.totalMarks,
      isPassed: sub.grade !== null,
      status: sub.status,
      date: sub.submittedAt,
    });
  });

  recentResults.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  // 8. Notifications Payload
  const formattedNotifications = notifications.map((nr) => ({
    id: nr.notificationId,
    recipientId: nr.id,
    title: nr.notification?.title || "Notification",
    message: nr.notification?.message || "",
    notifType: nr.notification?.notifType || "SYSTEM",
    targetType: nr.notification?.targetType,
    isRead: nr.isRead,
    createdAt: nr.notification?.createdAt,
  }));

  return {
    studentProfile: {
      studentId: student.studentId,
      studentCode: student.studentCode,
      fullName: student.user?.fullName || "Student",
      email: student.user?.email,
      phone: student.user?.phone,
      profileImage: student.user?.profileImage,
      address: student.address,
      dob: student.dob,
      status: student.user?.status || "ACTIVE",
      registrationSource: student.registrationSource || "ADMIN_MANUAL",
    },
    summaryMetrics: {
      enrolledCoursesCount: courses.length,
      overallProgressPct,
      upcomingTasksCount: upcomingAssignments.length + upcomingExams.length,
      paymentStatus: overallPaymentStatus,
      nextPaymentAmount: nextInstallment ? nextInstallment.amountDue : 0,
      nextPaymentDueDate: nextInstallment ? nextInstallment.dueDate : null,
      unreadNotificationCount,
    },
    continueLearning,
    courses,
    upcomingAssignments,
    upcomingExams,
    paymentSummary: {
      totalAmount: totalCourseAmount,
      paidAmount: totalPaidAmount,
      remainingAmount,
      paymentStatus: overallPaymentStatus,
      nextInstallment,
      alert: paymentAlert,
      allInstallments,
    },
    attendance: {
      attendanceRate,
      attendedSessions,
      totalSessions,
    },
    recentResults: recentResults.slice(0, 5),
    notifications: formattedNotifications,
    unreadNotificationCount,
  };
}

/**
 * Mark notification as read
 * @param {object} requestingUser
 * @param {number|string} notificationId
 * @returns {Promise<object>}
 */
async function markNotificationRead(requestingUser, notificationId) {
  if (!requestingUser || !requestingUser.userId) {
    const error = new Error("Authentication required");
    error.statusCode = 401;
    throw error;
  }
  await studentRepository.markNotificationAsRead(requestingUser.userId, notificationId);
  return { success: true, message: "Notification marked as read" };
}

/**
 * Mark all notifications as read
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function markAllNotificationsRead(requestingUser) {
  if (!requestingUser || !requestingUser.userId) {
    const error = new Error("Authentication required");
    error.statusCode = 401;
    throw error;
  }
  await studentRepository.markAllNotificationsAsRead(requestingUser.userId);
  return { success: true, message: "All notifications marked as read" };
}

module.exports = {
  registerStudent,
  generateStudentCode,
  getStudents,
  getStudentById,
  updateStudent,
  deleteStudent,
  bulkDeleteStudents,
  bulkUpdateStudentStatus,
  assignStudentToBatch,
  bulkAssignStudentsToBatch,
  getStudentBatches,
  updateStudentBatchEnrollment,
  removeStudentFromBatch,
  transferStudentBatch,
  unenrollStudentFromBatch,
  getStudentDashboard,
  markNotificationRead,
  markAllNotificationsRead,
  ALLOWED_USER_STATUSES,
  ALLOWED_SORT_FIELDS,
  ALLOWED_SORT_ORDERS,
};



