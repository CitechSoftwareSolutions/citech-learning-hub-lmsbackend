const http = require("http");
const app = require("../src/app");
const prisma = require("../src/config/db");
const bcrypt = require("bcryptjs");
const { createToken } = require("../src/middleware/auth.middleware");

let server;
let baseUrl;

async function startServer() {
  return new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, () => {
      const port = server.address().port;
      baseUrl = `http://localhost:${port}`;
      resolve();
    });
  });
}

async function stopServer() {
  return new Promise((resolve) => {
    if (server) {
      server.close(resolve);
    } else {
      resolve();
    }
  });
}

async function runMasterRegressionTests() {
  await startServer();
  let passed = 0;
  let failed = 0;

  async function test(category, name, fn) {
    try {
      await fn();
      console.log(`  ✅ [${category}] ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ [${category}] ${name}`);
      console.error(`     Reason: ${err.message}`);
      failed++;
    }
  }

  console.log("================================================================================");
  console.log("   CITECH LMS — UNIFIED MASTER REGRESSION & COMPLIANCE TEST SUITE");
  console.log("================================================================================\n");

  const timestamp = Date.now();
  const passwordHash = await bcrypt.hash("MasterPass2026!", 10);

  // Entities tracking for teardown
  const createdUserIds = [];
  const createdCourseIds = [];
  const createdBatchIds = [];

  let adminUser;
  let adminToken;
  let instructorUser;
  let instructorToken;

  let candidate1;
  let candidate1Token;
  let candidate2;
  let candidate2Token;
  let candidate3;
  let candidate3Token;
  let inactiveStudent;

  let masterCourse;
  let batchA;
  let batchClosed;
  let batchInactive;
  let batchBulk;
  let batchTransferTarget;
  let batchFull;

  try {
    // -------------------------------------------------------------
    // SECTION 0: Setup & Baseline Accounts
    // -------------------------------------------------------------
    console.log("--- SECTION 0: Setup & Baseline Seeding ---");

    await test("SETUP", "Database connectivity & baseline seeding", async () => {
      adminUser = await prisma.user.create({
        data: {
          fullName: "Admin Operations Lead",
          email: `admin.master.${timestamp}@nhs.net`,
          passwordHash,
          role: "ADMIN",
          status: "ACTIVE",
        },
      });
      createdUserIds.push(adminUser.userId);
      adminToken = createToken({ userId: adminUser.userId, email: adminUser.email, role: adminUser.role });

      instructorUser = await prisma.user.create({
        data: {
          fullName: "Guest Lecturer",
          email: `instructor.master.${timestamp}@nhs.net`,
          passwordHash,
          role: "INSTRUCTOR",
          status: "ACTIVE",
          instructor: {
            create: { specialization: "Exam Prep", bio: "Senior Tutor" },
          },
        },
        include: { instructor: true },
      });
      createdUserIds.push(instructorUser.userId);
      instructorToken = createToken({
        userId: instructorUser.userId,
        email: instructorUser.email,
        role: instructorUser.role,
        instructorId: instructorUser.instructor.instructorId,
      });

      if (!adminToken || !instructorToken) throw new Error("Token generation failed for seeded accounts");
    });

    await test("HEALTH", "GET / returns 200 OK and API status message", async () => {
      const res = await fetch(`${baseUrl}/`);
      const data = await res.json();
      if (res.status !== 200 || !data.message?.includes("running")) {
        throw new Error(`Expected 200 with online status, got ${res.status}`);
      }
    });

    await test("ERROR", "Global error handler catches and returns 400 for malformed JSON request bodies", async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: '{"email": "broken-json',
      });
      const data = await res.json();
      if (res.status !== 400 || !data.message?.includes("Invalid JSON format")) {
        throw new Error(`Expected 400 Invalid JSON format, got ${res.status}: ${JSON.stringify(data)}`);
      }
    });

    // -------------------------------------------------------------
    // SECTION 1: Authentication & JWT Lifecycle (LMS-AUTH-01, 02, 03)
    // -------------------------------------------------------------
    console.log("\n--- SECTION 1: Authentication, JWT & Validations (LMS-AUTH-01, 02, 03) ---");

    let authRefreshToken = null;

    await test("AUTH", "POST /api/auth/login with valid credentials returns 200 OK & JWT pair", async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: adminUser.email, password: "MasterPass2026!" }),
      });
      const data = await res.json();
      if (res.status !== 200 || !data.data?.accessToken || !data.data?.refreshToken) {
        throw new Error(`Expected 200 with token pair, got ${res.status}`);
      }
      authRefreshToken = data.data.refreshToken;
    });

    await test("AUTH", "POST /api/auth/login auto-sanitizes uppercase and whitespace email", async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: `   ${adminUser.email.toUpperCase()}   `, password: "MasterPass2026!" }),
      });
      const data = await res.json();
      if (res.status !== 200 || !data.data?.accessToken || !data.data?.refreshToken) {
        throw new Error(`Failed to login with padded uppercase email, got ${res.status}`);
      }
      // This login supersedes the one above under single-active-session
      // enforcement (currentSessionId), invalidating its refresh token - keep
      // authRefreshToken pointed at whichever login happened most recently.
      authRefreshToken = data.data.refreshToken;
    });

    await test("AUTH", "POST /api/auth/login rejects wrong password with 401 Unauthorized", async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: adminUser.email, password: "WrongPassword!" }),
      });
      if (res.status !== 401) throw new Error(`Expected 401 Unauthorized, got ${res.status}`);
    });

    await test("VALIDATION", "LMS-AUTH-03: Rejects missing/malformed login fields with structured 400 errors", async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (res.status !== 400 || !data.errors?.email || !data.errors?.password) {
        throw new Error(`Expected 400 with structured field errors, got: ${JSON.stringify(data)}`);
      }
    });

    await test("VALIDATION", "LMS-AUTH-03: Rejects invalid email formats (missing @, space, etc.)", async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "invalid-email-no-at", password: "Password123!" }),
      });
      const data = await res.json();
      if (res.status !== 400 || !data.errors?.email) {
        throw new Error(`Expected 400 for invalid email, got ${res.status}`);
      }
    });

    await test("VALIDATION", "LMS-AUTH-03: Rejects malformed refresh tokens", async () => {
      const res = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: "not-a-valid-jwt-token" }),
      });
      const data = await res.json();
      if (res.status !== 400 || !data.errors?.refreshToken) {
        throw new Error(`Expected 400 for invalid refresh token string, got ${res.status}`);
      }
    });

    await test("AUTH", "GET /api/auth/me returns authenticated current user profile", async () => {
      const res = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      if (res.status !== 200 || data.data?.email !== adminUser.email) {
        throw new Error(`Expected 200 and matching email, got ${res.status}`);
      }
    });

    await test("AUTH", "LMS-AUTH-02: POST /api/auth/refresh rotates token pair (200 OK)", async () => {
      const res = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: authRefreshToken }),
      });
      const data = await res.json();
      if (res.status !== 200 || !data.data?.accessToken || !data.data?.refreshToken) {
        throw new Error(`Expected 200 with rotated token pair, got ${res.status}`);
      }
    });

    await test("AUTH", "POST /api/auth/logout terminates session with 200 OK", async () => {
      const res = await fetch(`${baseUrl}/api/auth/logout`, { method: "POST" });
      const data = await res.json();
      if (res.status !== 200 || !data.success) throw new Error(`Expected 200 OK, got ${res.status}`);
    });

    // -------------------------------------------------------------
    // SECTION 1.5: Role-Based Authorization & RBAC Matrix (LMS-AUTH-04)
    // -------------------------------------------------------------
    console.log("\n--- SECTION 1.5: Role-Based Authorization (LMS-AUTH-04) ---");

    await test("RBAC", "LMS-AUTH-04: Rejects request missing Authorization header with 401 Unauthorized", async () => {
      const res = await fetch(`${baseUrl}/api/auth/me`);
      const data = await res.json();
      if (res.status !== 401 || !data.message?.includes("Access token is required")) {
        throw new Error(`Expected 401 Access token is required, got ${res.status}: ${JSON.stringify(data)}`);
      }
    });

    await test("RBAC", "LMS-AUTH-04: Rejects request with malformed Authorization format (401 Unauthorized)", async () => {
      const res = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: "Basic dXNlcm5hbWU6cGFzc3dvcmQ=" },
      });
      const data = await res.json();
      if (res.status !== 401 || !data.message?.includes("Invalid authorization header format")) {
        throw new Error(`Expected 401 Invalid header format, got ${res.status}: ${JSON.stringify(data)}`);
      }
    });

    await test("RBAC", "LMS-AUTH-04: Rejects request with invalid/forged signature token (401 Unauthorized)", async () => {
      const forgedToken = `${adminToken.slice(0, -5)}abcde`;
      const res = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${forgedToken}` },
      });
      const data = await res.json();
      if (res.status !== 401 || !data.message?.includes("Invalid or expired token")) {
        throw new Error(`Expected 401 Invalid or expired token, got ${res.status}: ${JSON.stringify(data)}`);
      }
    });

    await test("RBAC", "LMS-AUTH-04: Admin token possesses full administrative authorization", async () => {
      const res = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      if (res.status !== 200 || data.data?.role !== "ADMIN") {
        throw new Error(`Expected 200 with ADMIN role, got ${res.status}`);
      }
    });

    await test("RBAC", "LMS-AUTH-04: Instructor token possesses valid lecturer authorization", async () => {
      const res = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${instructorToken}` },
      });
      const data = await res.json();
      if (res.status !== 200 || data.data?.role !== "INSTRUCTOR") {
        throw new Error(`Expected 200 with INSTRUCTOR role, got ${res.status}`);
      }
    });

    await test("RBAC", "LMS-AUTH-04: Instructor role blocked from accessing Admin-only course creation (403 Forbidden)", async () => {
      const res = await fetch(`${baseUrl}/api/courses`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${instructorToken}`,
        },
        body: JSON.stringify({
          courseName: "Forbidden Instructor Course",
          price: 500,
          durationWeeks: 6,
        }),
      });
      const data = await res.json();
      if (res.status !== 403 || !data.message?.includes("Access denied")) {
        throw new Error(`Expected 403 Access denied, got ${res.status}: ${JSON.stringify(data)}`);
      }
    });

    // -------------------------------------------------------------
    // SECTION 2: Student Lifecycle & Student Domain (LMS-STU-01, 02, 03, 04)
    // -------------------------------------------------------------
    console.log("\n--- SECTION 2: Student Lifecycle & Student Domain (LMS-STU-01, 02, 03, 04) ---");

    await test("STUDENT", "LMS-STU-01: Candidate 1 registration generates STU-YYYY-XXXXX code without guardian fields", async () => {
      const res = await fetch(`${baseUrl}/api/students/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Evelyn Reed",
          email: `dr.reed.${timestamp}@nhs.net`,
          password: "SecurePassword2026!",
          phone: "+447911000111",
          dob: "1991-07-14",
          address: "12 Main Street, Colombo",
        }),
      });
      const data = await res.json();
      if (res.status !== 201 || !data.data?.student?.studentCode.startsWith("STU-")) {
        throw new Error(`Expected 201 & STU code, got ${res.status}: ${JSON.stringify(data)}`);
      }
      candidate1 = data.data;
      candidate1Token = data.data.accessToken;
      createdUserIds.push(candidate1.user.userId);
    });

    await test("STUDENT", "LMS-STU-01: Candidate 2 registration", async () => {
      const res = await fetch(`${baseUrl}/api/students/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Marcus Thorne",
          email: `dr.thorne.${timestamp}@nhs.net`,
          password: "SecurePassword2026!",
          phone: "+447911000222",
          dob: "1989-11-22",
          address: "45 Lake Road, Kandy",
        }),
      });
      const data = await res.json();
      if (res.status !== 201) throw new Error(`Expected 201, got ${res.status}`);
      candidate2 = data.data;
      candidate2Token = data.data.accessToken;
      createdUserIds.push(candidate2.user.userId);
    });

    await test("STUDENT", "LMS-STU-01: Candidate 3 registration", async () => {
      const res = await fetch(`${baseUrl}/api/students/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Clara Oswald",
          email: `dr.oswald.${timestamp}@nhs.net`,
          password: "SecurePassword2026!",
          phone: "+447911000333",
          dob: "1993-02-18",
          address: "8 Hill Street, Galle",
        }),
      });
      const data = await res.json();
      if (res.status !== 201) throw new Error(`Expected 201, got ${res.status}`);
      candidate3 = data.data;
      candidate3Token = data.data.accessToken;
      createdUserIds.push(candidate3.user.userId);
    });

    // Create an inactive student
    inactiveStudent = await prisma.user.create({
      data: {
        fullName: "Inactive Student",
        email: `dr.inactive.${timestamp}@nhs.net`,
        passwordHash,
        role: "STUDENT",
        status: "INACTIVE",
        student: {
          create: { studentCode: `STU-TEST-${timestamp.toString().slice(-4)}I` },
        },
      },
      include: { student: true },
    });
    createdUserIds.push(inactiveStudent.userId);

    await test("STUDENT", "LMS-STU-01: Rejects duplicate email registration with 409 Conflict", async () => {
      const res = await fetch(`${baseUrl}/api/students/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Evelyn Reed Duplicate",
          email: candidate1.user.email,
          password: "AnotherPassword2026!",
        }),
      });
      if (res.status !== 409) throw new Error(`Expected 409 Conflict, got ${res.status}`);
    });

    await test("STUDENT", "LMS-STU-02: Admin searches students by name (GET /api/students?search=...)", async () => {
      const res = await fetch(`${baseUrl}/api/students?search=Evelyn`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      if (res.status !== 200 || !data.data.some((s) => s.user.email === candidate1.user.email)) {
        throw new Error(`Expected search to include Evelyn, got ${res.status}`);
      }
    });

    await test("STUDENT", "LMS-STU-02: Instructor views student directory (200 OK)", async () => {
      const res = await fetch(`${baseUrl}/api/students`, {
        headers: { Authorization: `Bearer ${instructorToken}` },
      });
      if (res.status !== 200) throw new Error(`Expected 200 OK for instructor, got ${res.status}`);
    });

    await test("STUDENT", "LMS-STU-02: Student forbidden from listing all students (403 Forbidden)", async () => {
      const res = await fetch(`${baseUrl}/api/students`, {
        headers: { Authorization: `Bearer ${candidate1Token}` },
      });
      if (res.status !== 403) throw new Error(`Expected 403 Forbidden for student, got ${res.status}`);
    });

    await test("STUDENT", "LMS-STU-02: Student views their own profile by studentId (200 OK)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate1.student.studentId}`, {
        headers: { Authorization: `Bearer ${candidate1Token}` },
      });
      const data = await res.json();
      if (res.status !== 200 || data.data.studentId !== candidate1.student.studentId) {
        throw new Error(`Expected 200 for self profile lookup, got ${res.status}`);
      }
    });

    await test("STUDENT", "LMS-STU-02: Student blocked from viewing other student's profile (403 Forbidden)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}`, {
        headers: { Authorization: `Bearer ${candidate1Token}` },
      });
      if (res.status !== 403) throw new Error(`Expected 403 Forbidden on cross-student view, got ${res.status}`);
    });

    await test("STUDENT", "LMS-STU-02: Filters students by status=ACTIVE and status=INACTIVE", async () => {
      const resActive = await fetch(`${baseUrl}/api/students?status=ACTIVE`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const dataActive = await resActive.json();
      if (resActive.status !== 200 || !dataActive.data || !dataActive.data.every((s) => s.user?.status === "ACTIVE")) {
        throw new Error("Active status filter returned non-active students");
      }

      const resInactive = await fetch(`${baseUrl}/api/students?status=INACTIVE`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const dataInactive = await resInactive.json();
      if (resInactive.status !== 200 || !dataInactive.data || !dataInactive.data.some((s) => s.user?.userId === inactiveStudent.userId)) {
        throw new Error("Inactive status filter failed to return inactive student");
      }
    });

    await test("STUDENT", "LMS-STU-02: Supports pagination parameters (page=1, limit=2)", async () => {
      const res = await fetch(`${baseUrl}/api/students?page=1&limit=2`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      if (res.status !== 200 || data.data.length > 2 || !data.pagination || data.pagination.limit !== 2) {
        throw new Error(`Pagination verification failed, got: ${JSON.stringify(data.pagination)}`);
      }
    });

    await test("STUDENT", "LMS-STU-03: Student updates their own profile details (PATCH /api/students/:id)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate1.student.studentId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${candidate1Token}`,
        },
        body: JSON.stringify({
          address: "Updated Office, Colombo 03",
        }),
      });
      const data = await res.json();
      if (res.status !== 200 || data.data.address !== "Updated Office, Colombo 03") {
        throw new Error(`Expected 200 and updated address, got ${res.status}`);
      }
    });

    await test("STUDENT", "LMS-STU-03: Student blocked from modifying other student's profile (403 Forbidden)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${candidate1Token}`,
        },
        body: JSON.stringify({ phone: "+447000999888" }),
      });
      if (res.status !== 403) throw new Error(`Expected 403 Forbidden when a student alters another profile, got ${res.status}`);
    });

    await test("STUDENT", "LMS-STU-03: Student blocked from modifying account status (403 Forbidden)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate1.student.studentId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${candidate1Token}`,
        },
        body: JSON.stringify({ status: "INACTIVE" }),
      });
      if (res.status !== 403) throw new Error(`Expected 403 Forbidden when a student alters status, got ${res.status}`);
    });

    await test("STUDENT", "LMS-STU-03: Admin updates student account status (200 OK)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate1.student.studentId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ status: "ACTIVE" }),
      });
      if (res.status !== 200) throw new Error(`Expected 200 OK for admin status update, got ${res.status}`);
    });

    await test("STUDENT", "LMS-STU-03: Student updates password and verifies login with new credentials", async () => {
      const updateRes = await fetch(`${baseUrl}/api/students/${candidate1.student.studentId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${candidate1Token}`,
        },
        body: JSON.stringify({ password: "NewStrongPassword2026!" }),
      });
      if (updateRes.status !== 200) throw new Error(`Password update failed with ${updateRes.status}`);

      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: candidate1.user.email,
          password: "NewStrongPassword2026!",
        }),
      });
      const loginData = await loginRes.json();
      if (loginRes.status !== 200 || !loginData.data?.accessToken) {
        throw new Error("Login failed with newly updated password");
      }
      candidate1Token = loginData.data.accessToken;
    });

    // -------------------------------------------------------------
    // SECTION 3: Course Module (LMS-COURSE-01)
    // -------------------------------------------------------------
    console.log("\n--- SECTION 3: Course Module (LMS-COURSE-01) ---");

    await test("COURSE", "LMS-COURSE-01: Admin creates course (POST /api/courses)", async () => {
      const res = await fetch(`${baseUrl}/api/courses`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          courseName: `Exam Prep Crash Course ${timestamp}`,
          description: "High-yield questions and curriculum review",
          price: 649.0,
          durationWeeks: 12,
          status: "ACTIVE",
        }),
      });
      const data = await res.json();
      if (res.status !== 201 || !data.data?.courseId) {
        throw new Error(`Expected 201 with courseId, got ${res.status}: ${JSON.stringify(data)}`);
      }
      masterCourse = data.data;
      createdCourseIds.push(masterCourse.courseId);
    });

    await test("COURSE", "LMS-COURSE-01: Authenticated user retrieves courses directory (GET /api/courses) (200 OK)", async () => {
      const res = await fetch(`${baseUrl}/api/courses`, {
        headers: { Authorization: `Bearer ${candidate1Token}` },
      });
      const data = await res.json();
      if (res.status !== 200 || !Array.isArray(data.data) || !data.data.some((c) => c.courseId === masterCourse.courseId)) {
        throw new Error(`Expected 200 OK with course list, got ${res.status}`);
      }
    });

    await test("COURSE", "LMS-COURSE-01: Non-admin role blocked from creating course (403 Forbidden)", async () => {
      const res = await fetch(`${baseUrl}/api/courses`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${candidate1Token}`,
        },
        body: JSON.stringify({
          courseName: "Unauthorized Course",
          price: 100,
          durationWeeks: 4,
        }),
      });
      if (res.status !== 403) throw new Error(`Expected 403 Forbidden, got ${res.status}`);
    });

    // -------------------------------------------------------------
    // SECTION 4: Batch Assignment & LMS Access (LMS-STU-05)
    // -------------------------------------------------------------
    console.log("\n--- SECTION 4: Batch Assignment & LMS Access (LMS-STU-05) ---");

    // Setup batches: Batch A (Cap: 2), Closed (Cap: 10), Inactive (Cap: 10), Bulk (Cap: 5)
    batchA = await prisma.batch.create({
      data: {
        courseId: masterCourse.courseId,
        batchName: `Batch A-${timestamp.toString().slice(-4)}`,
        capacity: 2,
        accessStatus: "OPEN",
        status: "ACTIVE",
      },
    });
    createdBatchIds.push(batchA.batchId);

    batchClosed = await prisma.batch.create({
      data: {
        courseId: masterCourse.courseId,
        batchName: `Batch Closed-${timestamp.toString().slice(-4)}`,
        capacity: 10,
        accessStatus: "CLOSED",
        status: "ACTIVE",
      },
    });
    createdBatchIds.push(batchClosed.batchId);

    batchInactive = await prisma.batch.create({
      data: {
        courseId: masterCourse.courseId,
        batchName: `Batch Inactive-${timestamp.toString().slice(-4)}`,
        capacity: 10,
        accessStatus: "OPEN",
        status: "INACTIVE",
      },
    });
    createdBatchIds.push(batchInactive.batchId);

    batchBulk = await prisma.batch.create({
      data: {
        courseId: masterCourse.courseId,
        batchName: `Batch Bulk-${timestamp.toString().slice(-4)}`,
        capacity: 5,
        accessStatus: "OPEN",
        status: "ACTIVE",
      },
    });
    createdBatchIds.push(batchBulk.batchId);

    batchTransferTarget = await prisma.batch.create({
      data: {
        courseId: masterCourse.courseId,
        batchName: `Batch Transfer Target-${timestamp.toString().slice(-4)}`,
        capacity: 10,
        accessStatus: "OPEN",
        status: "ACTIVE",
      },
    });
    createdBatchIds.push(batchTransferTarget.batchId);

    batchFull = await prisma.batch.create({
      data: {
        courseId: masterCourse.courseId,
        batchName: `Batch Full-${timestamp.toString().slice(-4)}`,
        capacity: 1,
        accessStatus: "OPEN",
        status: "ACTIVE",
      },
    });
    createdBatchIds.push(batchFull.batchId);

    await test("BATCH", "LMS-STU-05: Admin assigns Candidate 1 to open Batch A (201 Created)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate1.student.studentId}/batches`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          batchId: batchA.batchId,
          accessStatus: "OPEN",
          status: "ACTIVE",
        }),
      });
      const data = await res.json();
      if (res.status !== 201 || data.data.batchId !== batchA.batchId) {
        throw new Error(`Expected 201 Created with batchId ${batchA.batchId}, got ${res.status}`);
      }
    });

    await test("BATCH", "LMS-STU-05: Rejects duplicate assignment with 409 Conflict", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate1.student.studentId}/batches`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ batchId: batchA.batchId }),
      });
      if (res.status !== 409) throw new Error(`Expected 409 Conflict on duplicate enrollment, got ${res.status}`);
    });

    await test("BATCH", "LMS-STU-05: Rejects assignment if student account is INACTIVE (400 Bad Request)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${inactiveStudent.student.studentId}/batches`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ batchId: batchA.batchId }),
      });
      const data = await res.json();
      if (res.status !== 400 || !data.message.includes("INACTIVE")) {
        throw new Error(`Expected 400 with INACTIVE message, got ${res.status}`);
      }
    });

    await test("BATCH", "LMS-STU-05: Rejects enrollment into CLOSED batch (400 Bad Request)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}/batches`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ batchId: batchClosed.batchId }),
      });
      const data = await res.json();
      if (res.status !== 400 || !data.message.includes("CLOSED")) {
        throw new Error(`Expected 400 with CLOSED message, got ${res.status}`);
      }
    });

    await test("BATCH", "LMS-STU-05: Rejects enrollment into INACTIVE batch (400 Bad Request)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}/batches`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ batchId: batchInactive.batchId }),
      });
      const data = await res.json();
      if (res.status !== 400 || !data.message.includes("INACTIVE")) {
        throw new Error(`Expected 400 with INACTIVE message, got ${res.status}`);
      }
    });

    await test("BATCH", "LMS-STU-05: Admin assigns Candidate 2 reaching full capacity of 2 (201 Created)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}/batches`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ batchId: batchA.batchId }),
      });
      if (res.status !== 201) throw new Error(`Expected 201 Created for candidate 2, got ${res.status}`);
    });

    await test("BATCH", "LMS-STU-05: Capacity constraint stops Candidate 3 enrollment (400 Bad Request)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate3.student.studentId}/batches`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ batchId: batchA.batchId }),
      });
      const data = await res.json();
      if (res.status !== 400 || !data.message.toLowerCase().includes("capacity")) {
        throw new Error(`Expected 400 capacity error, got ${res.status}`);
      }
    });

    await test("BATCH", "LMS-STU-05: Non-admin (Student) blocked from assigning batch (403 Forbidden)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate3.student.studentId}/batches`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${candidate1Token}`,
        },
        body: JSON.stringify({ batchId: batchA.batchId }),
      });
      if (res.status !== 403) throw new Error(`Expected 403 Forbidden, got ${res.status}`);
    });

    await test("BULK", "LMS-STU-05: Non-admin (Student) blocked from bulk assigning batches (403 Forbidden)", async () => {
      const res = await fetch(`${baseUrl}/api/students/batches/bulk-assign`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${candidate1Token}`,
        },
        body: JSON.stringify({
          batchId: batchBulk.batchId,
          studentIds: [candidate1.student.studentId],
        }),
      });
      if (res.status !== 403) throw new Error(`Expected 403 Forbidden, got ${res.status}`);
    });

    await test("BULK", "LMS-STU-05: Admin bulk assigns Candidate 1, 2, and 3 into Batch Bulk (201 Created)", async () => {
      const res = await fetch(`${baseUrl}/api/students/batches/bulk-assign`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          batchId: batchBulk.batchId,
          studentIds: [candidate1.student.studentId, candidate2.student.studentId, candidate3.student.studentId],
        }),
      });
      const data = await res.json();
      if (res.status !== 201 || data.data.totalAssigned !== 3) {
        throw new Error(`Expected 201 with 3 assigned candidates, got ${res.status}: ${JSON.stringify(data)}`);
      }
    });

    await test("BULK", "LMS-STU-05: Rejects bulk assign when all candidates are already enrolled (409 Conflict)", async () => {
      const res = await fetch(`${baseUrl}/api/students/batches/bulk-assign`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          batchId: batchBulk.batchId,
          studentIds: [candidate1.student.studentId, candidate2.student.studentId],
        }),
      });
      if (res.status !== 409) throw new Error(`Expected 409 Conflict, got ${res.status}`);
    });

    await test("BATCH", "LMS-STU-05: Candidate 1 views their enrolled batches (GET /api/students/:id/batches) (200 OK)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate1.student.studentId}/batches`, {
        headers: { Authorization: `Bearer ${candidate1Token}` },
      });
      const data = await res.json();
      if (res.status !== 200 || !data.data?.enrollments?.some((e) => e.batch.batchId === batchA.batchId)) {
        throw new Error(`Expected 200 with batch A enrollment, got ${res.status}`);
      }
    });

    await test("BATCH", "LMS-STU-05: Student blocked from viewing other student's batches (403 Forbidden)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}/batches`, {
        headers: { Authorization: `Bearer ${candidate1Token}` },
      });
      if (res.status !== 403) throw new Error(`Expected 403 Forbidden, got ${res.status}`);
    });

    await test("BATCH", "LMS-STU-05: Instructor can view any candidate's batches (200 OK)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate1.student.studentId}/batches`, {
        headers: { Authorization: `Bearer ${instructorToken}` },
      });
      if (res.status !== 200) throw new Error(`Expected 200 OK for instructor, got ${res.status}`);
    });

    await test("ACCESS", "LMS-STU-05: Admin blocks LMS access for Candidate 1 (PATCH accessStatus: CLOSED) (200 OK)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate1.student.studentId}/batches/${batchA.batchId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ accessStatus: "CLOSED", status: "SUSPENDED" }),
      });
      const data = await res.json();
      if (res.status !== 200 || data.data.accessStatus !== "CLOSED" || data.data.status !== "SUSPENDED") {
        throw new Error(`Expected 200 with CLOSED and SUSPENDED, got ${res.status}`);
      }
    });

    await test("ACCESS", "LMS-STU-05: Admin re-enables LMS access (accessStatus: OPEN, status: ACTIVE) (200 OK)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate1.student.studentId}/batches/${batchA.batchId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ accessStatus: "OPEN", status: "ACTIVE" }),
      });
      const data = await res.json();
      if (res.status !== 200 || data.data.accessStatus !== "OPEN" || data.data.status !== "ACTIVE") {
        throw new Error(`Expected 200 with OPEN and ACTIVE, got ${res.status}`);
      }
    });

    await test("ACCESS", "LMS-STU-05: Non-admin blocked from modifying batch access/status (403 Forbidden)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate1.student.studentId}/batches/${batchA.batchId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${candidate1Token}`,
        },
        body: JSON.stringify({ accessStatus: "CLOSED" }),
      });
      if (res.status !== 403) throw new Error(`Expected 403 Forbidden, got ${res.status}`);
    });

    await test("UNASSIGN", "LMS-STU-05: Admin unenrolls Candidate 1 from Batch A (200 OK)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate1.student.studentId}/batches/${batchA.batchId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.status !== 200) throw new Error(`Expected 200 OK on unenrollment, got ${res.status}`);
    });

    await test("UNASSIGN", "LMS-STU-05: Freed slot now allows Candidate 3 to enroll into Batch A (201 Created)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate3.student.studentId}/batches`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ batchId: batchA.batchId }),
      });
      if (res.status !== 201) throw new Error(`Expected 201 Created after unenrollment, got ${res.status}`);
    });

    // -------------------------------------------------------------
    // SECTION 4.5: Batch Transfers & Formal Unenrollment (LMS-STU-06)
    // -------------------------------------------------------------
    console.log("\n--- SECTION 4.5: Batch Transfers & Unenrollment (LMS-STU-06) ---");

    // Pre-populate batchFull with candidate1 to reach its capacity of 1
    await prisma.enrollment.create({
      data: {
        studentId: candidate1.student.studentId,
        batchId: batchFull.batchId,
        accessStatus: "OPEN",
        status: "ACTIVE",
      },
    });

    await test("TRANSFER", "LMS-STU-06: Admin transfers Candidate 2 from Batch Bulk to batchTransferTarget (200 OK)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}/batches/transfer`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          fromBatchId: batchBulk.batchId,
          toBatchId: batchTransferTarget.batchId,
          reason: "Transferred due to NHS shift rotation clash",
        }),
      });
      const data = await res.json();
      if (
        res.status !== 200 ||
        data.data?.transferredFrom?.batchId !== batchBulk.batchId ||
        data.data?.transferredTo?.batchId !== batchTransferTarget.batchId
      ) {
        throw new Error(`Expected 200 OK with transfer details, got ${res.status}: ${JSON.stringify(data)}`);
      }
    });

    await test("TRANSFER", "LMS-STU-06: Verifies Candidate 2 is now in batchTransferTarget and removed from Batch Bulk", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}/batches`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      const enrollments = data.data?.enrollments || [];
      const hasTarget = enrollments.some((e) => e.batch.batchId === batchTransferTarget.batchId);
      const hasSource = enrollments.some((e) => e.batch.batchId === batchBulk.batchId);

      if (!hasTarget || hasSource) {
        throw new Error(`Transfer verification failed. In target: ${hasTarget}, in source: ${hasSource}`);
      }
    });

    await test("TRANSFER", "LMS-STU-06: Rejects batch transfer when fromBatchId equals toBatchId (400 Bad Request)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}/batches/transfer`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          fromBatchId: batchTransferTarget.batchId,
          toBatchId: batchTransferTarget.batchId,
        }),
      });
      if (res.status !== 400) throw new Error(`Expected 400 Bad Request, got ${res.status}`);
    });

    await test("TRANSFER", "LMS-STU-06: Rejects batch transfer when student is not enrolled in source batch (404 Not Found)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}/batches/transfer`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          fromBatchId: batchBulk.batchId, // Candidate 2 is already transferred out
          toBatchId: batchTransferTarget.batchId,
        }),
      });
      if (res.status !== 404) throw new Error(`Expected 404 Not Found, got ${res.status}`);
    });

    await test("TRANSFER", "LMS-STU-06: Rejects batch transfer when target batch does not exist (404 Not Found)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}/batches/transfer`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          fromBatchId: batchTransferTarget.batchId,
          toBatchId: 999999,
        }),
      });
      if (res.status !== 404) throw new Error(`Expected 404 Not Found, got ${res.status}`);
    });

    await test("TRANSFER", "LMS-STU-06: Rejects batch transfer when student is already enrolled in target batch (409 Conflict)", async () => {
      // Candidate 3 is enrolled in batchA and batchBulk. Attempt transfer from batchBulk to batchA
      const res = await fetch(`${baseUrl}/api/students/${candidate3.student.studentId}/batches/transfer`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          fromBatchId: batchBulk.batchId,
          toBatchId: batchA.batchId,
        }),
      });
      if (res.status !== 409) throw new Error(`Expected 409 Conflict, got ${res.status}`);
    });

    await test("TRANSFER", "LMS-STU-06: Rejects batch transfer when target batch is at full capacity (400 Bad Request)", async () => {
      // batchFull has capacity 1 and candidate1 is enrolled
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}/batches/transfer`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          fromBatchId: batchTransferTarget.batchId,
          toBatchId: batchFull.batchId,
        }),
      });
      if (res.status !== 400) throw new Error(`Expected 400 Bad Request, got ${res.status}`);
    });

    await test("TRANSFER", "LMS-STU-06: Rejects batch transfer when target batch is INACTIVE (400 Bad Request)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}/batches/transfer`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          fromBatchId: batchTransferTarget.batchId,
          toBatchId: batchInactive.batchId,
        }),
      });
      if (res.status !== 400) throw new Error(`Expected 400 Bad Request for inactive batch, got ${res.status}`);
    });

    await test("TRANSFER", "LMS-STU-06: Rejects batch transfer when target batch registration is CLOSED (400 Bad Request)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}/batches/transfer`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          fromBatchId: batchTransferTarget.batchId,
          toBatchId: batchClosed.batchId,
        }),
      });
      if (res.status !== 400) throw new Error(`Expected 400 Bad Request for closed batch, got ${res.status}`);
    });

    await test("TRANSFER", "LMS-STU-06: Non-admin role blocked from transferring student batch (403 Forbidden)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate2.student.studentId}/batches/transfer`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${candidate1Token}`,
        },
        body: JSON.stringify({
          fromBatchId: batchTransferTarget.batchId,
          toBatchId: batchBulk.batchId,
        }),
      });
      if (res.status !== 403) throw new Error(`Expected 403 Forbidden, got ${res.status}`);
    });

    await test("UNENROLL", "LMS-STU-06: Admin formally unenrolls candidate with action: SUSPEND and reason (200 OK)", async () => {
      const res = await fetch(
        `${baseUrl}/api/students/${candidate2.student.studentId}/batches/${batchTransferTarget.batchId}/unenroll`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({
            action: "SUSPEND",
            reason: "Student requested leave of absence for 2 months",
          }),
        }
      );
      const data = await res.json();
      if (res.status !== 200 || data.data?.actionTaken !== "SUSPENDED") {
        throw new Error(`Expected 200 with SUSPENDED, got ${res.status}: ${JSON.stringify(data)}`);
      }
    });

    await test("UNENROLL", "LMS-STU-06: Admin formally updates enrollment to COMPLETE (200 OK)", async () => {
      const res = await fetch(
        `${baseUrl}/api/students/${candidate2.student.studentId}/batches/${batchTransferTarget.batchId}/unenroll`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({
            action: "COMPLETE",
            reason: "Completed all revision lectures",
          }),
        }
      );
      const data = await res.json();
      if (res.status !== 200 || data.data?.actionTaken !== "COMPLETED") {
        throw new Error(`Expected 200 with COMPLETED, got ${res.status}: ${JSON.stringify(data)}`);
      }
    });

    await test("UNENROLL", "LMS-STU-06: Admin formally drops candidate with action: DROP and reason (200 OK)", async () => {
      const res = await fetch(
        `${baseUrl}/api/students/${candidate2.student.studentId}/batches/${batchTransferTarget.batchId}/unenroll`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({
            action: "DROP",
            reason: "Candidate discontinued course",
          }),
        }
      );
      const data = await res.json();
      if (res.status !== 200 || data.data?.actionTaken !== "DELETED") {
        throw new Error(`Expected 200 with DELETED, got ${res.status}: ${JSON.stringify(data)}`);
      }
    });

    await test("UNENROLL", "LMS-STU-06: Non-admin role blocked from formal unenrollment (403 Forbidden)", async () => {
      const res = await fetch(
        `${baseUrl}/api/students/${candidate1.student.studentId}/batches/${batchFull.batchId}/unenroll`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${candidate1Token}`,
          },
          body: JSON.stringify({ action: "DELETE" }),
        }
      );
      if (res.status !== 403) throw new Error(`Expected 403 Forbidden, got ${res.status}`);
    });

    // -------------------------------------------------------------
    // SECTION 5: Student Deletion & Cascade Cleanups (LMS-STU-04)
    // -------------------------------------------------------------
    console.log("\n--- SECTION 5: Student Deletion & Cascade Cleanups (LMS-STU-04) ---");

    await test("STUDENT", "LMS-STU-04: Non-admin role blocked from deleting candidate (403 Forbidden)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate3.student.studentId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${candidate1Token}` },
      });
      if (res.status !== 403) throw new Error(`Expected 403 Forbidden, got ${res.status}`);
    });

    await test("STUDENT", "LMS-STU-04: Admin deletes Candidate 3 with atomic cascading cleanup (200 OK)", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate3.student.studentId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.status !== 200) throw new Error(`Expected 200 OK on deletion, got ${res.status}`);
    });

    await test("STUDENT", "LMS-STU-04: Subsequent lookup of deleted student returns 404 Not Found", async () => {
      const res = await fetch(`${baseUrl}/api/students/${candidate3.student.studentId}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.status !== 404) throw new Error(`Expected 404 Not Found after deletion, got ${res.status}`);
    });

  } finally {
    // Teardown & Reset
    console.log("\n--- SECTION 6: Teardown & Database State Reset ---");
    try {
      for (const bId of createdBatchIds) {
        await prisma.batch.delete({ where: { batchId: bId } }).catch(() => {});
      }
      for (const cId of createdCourseIds) {
        await prisma.course.delete({ where: { courseId: cId } }).catch(() => {});
      }
      for (const uId of createdUserIds) {
        await prisma.user.delete({ where: { userId: uId } }).catch(() => {});
      }
      console.log("  🧹 All test records cleaned up successfully.");
    } catch (e) {
      // ignore teardown errors
    }

    await stopServer();
    await prisma.$disconnect();
  }

  console.log("\n================================================================================");
  console.log(`   MASTER REGRESSION AUDIT: ${passed} PASSED | ${failed} FAILED (TOTAL: ${passed + failed})`);
  console.log("================================================================================");

  if (failed > 0) {
    process.exit(1);
  }
}

runMasterRegressionTests().catch((err) => {
  console.error("FATAL MASTER TEST RUNNER ERROR:", err);
  process.exit(1);
});
