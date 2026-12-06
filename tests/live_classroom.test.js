/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Built-in live classroom (Daily): who may host or join a class, when the room opens,
 * what goes into the Daily room and meeting token, and website guests joining through
 * their personal link.
 *
 * ZERO connection to a database or to Daily: the database is a fake object and
 * global fetch is replaced by a fake Daily API.
 *
 * Run: node tests/live_classroom.test.js
 */

const assert = require("assert");

process.env.DAILY_API_KEY = "test-daily-key";
process.env.DAILY_ROOM_PREFIX = "citech-test";

// ── Fake database ─────────────────────────────────────────────────────────
const NOW = new Date("2026-12-01T10:00:00Z");
const min = (m) => new Date(NOW.getTime() + m * 60000);

let db;
function resetDb() {
  db = {
    batches: [
      { batchId: 1, courseId: 10, batchName: "Batch A", course: { courseId: 10, courseName: "Maths" } },
      { batchId: 2, courseId: 10, batchName: "Batch B", course: { courseId: 10, courseName: "Maths" } },
      { batchId: 3, courseId: 20, batchName: "Free batch", status: "ACTIVE", course: { courseId: 20, courseName: "Free intro", isFree: true, status: "ACTIVE" } },
    ],
    sessions: [
      // starts in 20 minutes, 3 hours long
      { sessionId: 100, batchId: 1, sessionNumber: 1, title: "Algebra", scheduledStartAt: min(20), scheduledEndAt: min(200), status: "SCHEDULED" },
      // starts in 45 minutes
      { sessionId: 101, batchId: 1, sessionNumber: 2, title: null, scheduledStartAt: min(45), scheduledEndAt: min(225), status: "SCHEDULED" },
      // ended 2 hours ago
      { sessionId: 102, batchId: 1, sessionNumber: 3, title: "Old", scheduledStartAt: min(-300), scheduledEndAt: min(-120), status: "SCHEDULED" },
      // another batch
      // free course class, open now
      { sessionId: 104, batchId: 3, sessionNumber: 1, title: "Free class", scheduledStartAt: min(10), scheduledEndAt: min(70), status: "SCHEDULED" },
      { sessionId: 103, batchId: 2, sessionNumber: 1, title: "Elsewhere", scheduledStartAt: min(10), scheduledEndAt: min(100), status: "SCHEDULED" },
    ],
    enrollments: [{ enrollmentId: 1, studentId: 7, batchId: 1, accessStatus: "OPEN", status: "ACTIVE" }],
    instructors: [
      { instructorId: 3, userId: 30 },
      { instructorId: 4, userId: 40 },
      { instructorId: 5, userId: 50 },
    ],
    assignments: [
      { instructorId: 3, courseId: 10, batchId: 1 },
      { instructorId: 5, courseId: 10, batchId: null }, // teaches every batch of the course
    ],
    workshops: [
      { workshopId: 200, title: "Paid workshop", price: 5000, status: "PUBLISHED", startsAt: min(10), endsAt: min(130), liveRoomEnabled: true, hostInstructorId: 4, host: null },
      { workshopId: 201, title: "Free workshop", price: 0, status: "PUBLISHED", startsAt: min(10), endsAt: min(130), liveRoomEnabled: true, hostInstructorId: 4, host: null },
    ],
    bookings: [
      { bookingId: 900, workshopId: 200, studentId: 7, status: "PAID" },
    ],
    joins: [],
    users: [{ userId: 70, fullName: "Student Seven" }],
  };
}
resetDb();

const matchWhere = (row, where = {}) =>
  Object.entries(where).every(([k, v]) => {
    if (k === "OR") return v.some((w) => matchWhere(row, w));
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("in" in v) return v.in.includes(row[k]);
      if ("not" in v) return row[k] !== v.not;
      return true;
    }
    return row[k] === v;
  });

const fakePrisma = {
  courseSession: {
    async findUnique({ where }) {
      const s = db.sessions.find((x) => x.sessionId === where.sessionId);
      return s ? { ...s, batch: db.batches.find((b) => b.batchId === s.batchId) } : null;
    },
    async updateMany({ where, data }) {
      let count = 0;
      for (const s of db.sessions) {
        if (s.sessionId !== where.sessionId) continue;
        if ("actualStartAt" in where && (s.actualStartAt ?? null) !== where.actualStartAt) continue;
        if ("actualEndAt" in where && (s.actualEndAt ?? null) !== where.actualEndAt) continue;
        Object.assign(s, data);
        count += 1;
      }
      return { count };
    },
  },
  workshop: {
    async findUnique({ where }) {
      return db.workshops.find((w) => w.workshopId === where.workshopId) || null;
    },
  },
  enrollment: {
    async findFirst({ where }) {
      return db.enrollments.find((e) => matchWhere(e, where)) || null;
    },
  },
  instructor: {
    async findUnique({ where }) {
      return db.instructors.find((i) => i.userId === where.userId) || null;
    },
  },
  lecturerAssignment: {
    async count({ where }) {
      return db.assignments.filter((a) => a.instructorId === where.instructorId && matchWhere(a, { OR: where.OR })).length;
    },
  },
  workshopBooking: {
    async findFirst({ where }) {
      return db.bookings.find((b) => matchWhere(b, where)) || null;
    },
  },
  liveRoomJoin: {
    async create({ data }) {
      db.joins.push(data);
      return data;
    },
  },
  user: {
    async findUnique({ where }) {
      return db.users.find((u) => u.userId === where.userId) || null;
    },
  },
};
const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = { id: dbModulePath, filename: dbModulePath, loaded: true, exports: fakePrisma };

// Payment standing: a student is locked when `lockedStudents` has them
const lockedStudents = new Set();
const paymentPath = require.resolve("../src/services/paymentAccess.service");
require.cache[paymentPath] = {
  id: paymentPath,
  filename: paymentPath,
  loaded: true,
  exports: {
    async evaluateStudentAccess(studentId) {
      return { locked: lockedStudents.has(studentId) };
    },
    checkMaterialAccess(_material, accessEval) {
      return accessEval.locked ? { isAccessible: false, lockReason: "PAYMENT_OVERDUE" } : { isAccessible: true, lockReason: null };
    },
  },
};

// Guest passes: the token "w_guest" belongs to a paid booking of the paid workshop
const passPath = require.resolve("../src/services/eventPass.service");
const realPass = require(passPath);
let passRevoked = false;
let passWorkshopId = 200;
require.cache[passPath].exports = {
  ...realPass,
  async loadPass(token) {
    if (token !== "w_guest") return null;
    const event = db.workshops.find((w) => w.workshopId === passWorkshopId);
    return {
      kind: "workshop",
      booking: { bookingId: 901, firstName: "Gina", lastName: "Guest", passRevokedAt: passRevoked ? NOW : null, passLastOpenedAt: null },
      event,
    };
  },
  recordVisit() {},
};

// ── Fake Daily API ────────────────────────────────────────────────────────
let dailyRooms;
let dailyCalls;
function resetDaily() {
  dailyRooms = new Map();
  dailyCalls = [];
}
resetDaily();
global.fetch = async (url, init = {}) => {
  const path = url.replace("https://api.daily.co/v1", "");
  const body = init.body ? JSON.parse(init.body) : null;
  dailyCalls.push({ method: init.method, path, body, auth: init.headers?.Authorization });
  const respond = (status, data) => ({ ok: status < 300, status, text: async () => JSON.stringify(data) });
  const roomMatch = path.match(/^\/rooms\/([^/]+)$/);
  if (init.method === "GET" && roomMatch) {
    const room = dailyRooms.get(decodeURIComponent(roomMatch[1]));
    return room ? respond(200, room) : respond(404, { error: "not-found" });
  }
  if (init.method === "POST" && path === "/rooms") {
    const room = { name: body.name, url: `https://citech.daily.co/${body.name}`, privacy: body.privacy, config: body.properties };
    dailyRooms.set(body.name, room);
    return respond(200, room);
  }
  if (init.method === "POST" && roomMatch) {
    const room = dailyRooms.get(decodeURIComponent(roomMatch[1]));
    room.config = body.properties;
    return respond(200, room);
  }
  if (init.method === "POST" && path === "/meeting-tokens") {
    return respond(200, { token: `tok:${JSON.stringify(body.properties)}` });
  }
  return respond(400, { error: "unexpected" });
};

const live = require("../src/services/liveClassroom.service");

// ── Helpers ───────────────────────────────────────────────────────────────
const student = { userId: 70, role: "STUDENT", studentId: 7, fullName: "Student Seven" };
const strangerStudent = { userId: 71, role: "STUDENT", studentId: 8, fullName: "Other Student" };
const admin = { userId: 1, role: "ADMIN", fullName: "Admin" };
const lecturer = { userId: 30, role: "INSTRUCTOR", fullName: "Lecturer Three" };
const otherLecturer = { userId: 40, role: "INSTRUCTOR", fullName: "Lecturer Four" };
const courseLecturer = { userId: 50, role: "INSTRUCTOR", fullName: "Lecturer Five" };
const tokenProps = (result) => JSON.parse(result.token.slice(4));

async function rejects(promise, status, pattern) {
  try {
    await promise;
  } catch (err) {
    assert.strictEqual(err.statusCode, status, `expected ${status}, got ${err.statusCode}: ${err.message}`);
    if (pattern) assert.match(err.message, pattern);
    return;
  }
  assert.fail(`expected a ${status} error`);
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ── Course classes ────────────────────────────────────────────────────────
test("enrolled student joins as a participant: muted, camera off, cannot record", async () => {
  const r = await live.joinAsUser(student, "course-session", 100, NOW);
  assert.strictEqual(r.isHost, false);
  assert.strictEqual(r.roomUrl, "https://citech.daily.co/citech-test-cs-100");
  const t = tokenProps(r);
  assert.strictEqual(t.room_name, "citech-test-cs-100");
  assert.strictEqual(t.is_owner, false);
  assert.strictEqual(t.user_name, "Student Seven");
  assert.strictEqual(t.start_audio_off, true);
  assert.strictEqual(t.start_video_off, true);
  assert.strictEqual(t.enable_recording, undefined);
  assert.strictEqual(t.enable_recording_ui, false);
});

test("the room is private, has chat, and opens 60 min before / closes 30 min after", async () => {
  await live.joinAsUser(student, "course-session", 100, NOW);
  const room = dailyRooms.get("citech-test-cs-100");
  assert.strictEqual(room.privacy, "private");
  const c = room.config;
  assert.strictEqual(c.enable_chat, true);
  assert.strictEqual(c.start_audio_off, true);
  assert.strictEqual(c.start_video_off, true);
  assert.strictEqual(c.eject_at_room_exp, true);
  assert.strictEqual(c.max_participants, undefined); // the Daily plan default
  assert.strictEqual(c.nbf, Math.floor(min(20 - 60).getTime() / 1000));
  assert.strictEqual(c.exp, Math.floor(min(200 + 30).getTime() / 1000));
  assert.ok(dailyCalls.every((call) => call.auth === "Bearer test-daily-key"));
});

test("a second join reuses the room instead of creating another", async () => {
  await live.joinAsUser(student, "course-session", 100, NOW);
  await live.joinAsUser(admin, "course-session", 100, NOW);
  assert.strictEqual(dailyCalls.filter((c) => c.method === "POST" && c.path === "/rooms").length, 1);
});

test("a room created at the same moment by someone else is reused", async () => {
  const realFetch = global.fetch;
  let firstGet = true;
  global.fetch = async (url, init = {}) => {
    // The first look finds no room, but by the time we create it another join already has
    if (init.method === "GET" && firstGet) {
      firstGet = false;
      const name = decodeURIComponent(url.split("/rooms/")[1]);
      dailyRooms.set(name, { name, url: `https://citech.daily.co/${name}`, privacy: "private", config: {} });
      return { ok: false, status: 404, text: async () => "{}" };
    }
    if (init.method === "POST" && url.endsWith("/rooms")) {
      return { ok: false, status: 400, text: async () => JSON.stringify({ error: "invalid-request-error", info: "a room named x already exists" }) };
    }
    return realFetch(url, init);
  };
  try {
    const r = await live.joinAsUser(student, "course-session", 100, NOW);
    assert.strictEqual(r.roomUrl, "https://citech.daily.co/citech-test-cs-100");
  } finally {
    global.fetch = realFetch;
  }
});

test("a rescheduled class updates the room's window", async () => {
  await live.joinAsUser(student, "course-session", 100, NOW);
  db.sessions[0].scheduledEndAt = min(260);
  await live.joinAsUser(student, "course-session", 100, NOW);
  assert.ok(dailyCalls.some((c) => c.method === "POST" && c.path === "/rooms/citech-test-cs-100"));
  assert.strictEqual(dailyRooms.get("citech-test-cs-100").config.exp, Math.floor(min(290).getTime() / 1000));
});

test("a student of another batch cannot join", async () => {
  await rejects(live.joinAsUser(strangerStudent, "course-session", 100, NOW), 403, /not enrolled/);
});

test("a student with an overdue payment cannot join", async () => {
  lockedStudents.add(7);
  await rejects(live.joinAsUser(student, "course-session", 100, NOW), 403, /payment/);
});

test("students cannot join earlier than 30 minutes before; the lecturer can (60 minutes)", async () => {
  await rejects(live.joinAsUser(student, "course-session", 101, NOW), 409, /not open yet/);
  const r = await live.joinAsUser(lecturer, "course-session", 101, NOW);
  assert.strictEqual(r.isHost, true);
});

test("the batch lecturer hosts: owner token that can record", async () => {
  const r = await live.joinAsUser(lecturer, "course-session", 100, NOW);
  const t = tokenProps(r);
  assert.strictEqual(t.is_owner, true);
  assert.strictEqual(t.enable_recording, "cloud");
});

test("a lecturer assigned to the whole course hosts every batch's classes", async () => {
  const r = await live.joinAsUser(courseLecturer, "course-session", 100, NOW);
  assert.strictEqual(r.isHost, true);
});

test("a lecturer of another batch cannot host", async () => {
  await rejects(live.joinAsUser(otherLecturer, "course-session", 100, NOW), 403, /not a lecturer/);
});

test("an ended class cannot be joined", async () => {
  await rejects(live.joinAsUser(student, "course-session", 102, NOW), 410);
});

test("every batch's classes use the live classroom; an unknown class is not found", async () => {
  const r = await live.joinAsUser(admin, "course-session", 103, NOW);
  assert.strictEqual(r.roomUrl, "https://citech.daily.co/citech-test-cs-103");
  await rejects(live.joinAsUser(admin, "course-session", 999, NOW), 404);
});

test("a cancelled class cannot be joined", async () => {
  db.sessions[0].status = "CANCELLED";
  await rejects(live.joinAsUser(student, "course-session", 100, NOW), 409, /cancelled/);
});

test("every join is recorded for the hosts", async () => {
  await live.joinAsUser(student, "course-session", 100, NOW);
  await live.joinAsUser(lecturer, "course-session", 100, NOW);
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(
    db.joins.map((j) => [j.displayName, j.isHost, j.courseSessionId]),
    [
      ["Student Seven", false, 100],
      ["Lecturer Three", true, 100],
    ]
  );
});

test("anyone can join a free course class with a name, as a participant", async () => {
  const r = await live.joinFreeCourseSession(20, 104, { name: "  Visitor   Name " }, NOW);
  const t = tokenProps(r);
  assert.strictEqual(t.user_name, "Visitor Name");
  assert.strictEqual(t.is_owner, false);
  assert.match(t.user_id, /^g[0-9a-f]{16}$/);
});

test("free course join: needs a name, the right course, and a free course", async () => {
  await rejects(live.joinFreeCourseSession(20, 104, { name: "" }, NOW), 400);
  await rejects(live.joinFreeCourseSession(99, 104, { name: "Visitor" }, NOW), 404);
  // a paid course's class cannot be joined publicly
  await rejects(live.joinFreeCourseSession(10, 100, { name: "Visitor" }, NOW), 404);
});

// ── Workshops ─────────────────────────────────────────────────────────────
test("a student with a paid seat joins a paid workshop's room", async () => {
  const r = await live.joinAsUser(student, "workshop", 200, NOW);
  assert.strictEqual(r.mode, "room");
  assert.strictEqual(tokenProps(r).is_owner, false);
  assert.strictEqual(r.roomUrl, "https://citech.daily.co/citech-test-ws-200");
});

test("a student without a seat cannot join a paid workshop", async () => {
  await rejects(live.joinAsUser(strangerStudent, "workshop", 200, NOW), 403, /seat/);
});

test("only the assigned lecturer hosts a workshop", async () => {
  const r = await live.joinAsUser(otherLecturer, "workshop", 200, NOW);
  assert.strictEqual(r.isHost, true);
  await rejects(live.joinAsUser(lecturer, "workshop", 200, NOW), 403);
});

test("a free workshop: a student with a (free) seat joins the room like any other", async () => {
  db.bookings.push({ bookingId: 902, workshopId: 201, studentId: 7, status: "PAID" });
  const r = await live.joinAsUser(student, "workshop", 201, NOW);
  assert.strictEqual(r.mode, "room");
  assert.strictEqual(r.subtitle, "Free workshop");
  assert.strictEqual(tokenProps(r).is_owner, false);
});

// ── Website guests ────────────────────────────────────────────────────────
test("a website guest joins a paid workshop through their personal link", async () => {
  const r = await live.joinWithPass("w_guest", NOW);
  const t = tokenProps(r);
  assert.strictEqual(t.user_name, "Gina Guest");
  assert.strictEqual(t.user_id, "b901");
  assert.strictEqual(t.is_owner, false);
});

test("a switched-off or unknown link is refused", async () => {
  await rejects(live.joinWithPass("w_nope", NOW), 404);
  passRevoked = true;
  await rejects(live.joinWithPass("w_guest", NOW), 403);
});

test("a guest of a free workshop joins its room", async () => {
  passWorkshopId = 201;
  const r = await live.joinWithPass("w_guest", NOW);
  assert.strictEqual(r.roomUrl, "https://citech.daily.co/citech-test-ws-201");
});

// ── Listing ───────────────────────────────────────────────────────────────
test("window: students 30 min early, hosts 60 min early, room expires 30 min after", () => {
  const w = live.windowFor(min(0), min(120));
  assert.strictEqual(live.stateOf(w, false, min(-31)), "UPCOMING");
  assert.strictEqual(live.stateOf(w, false, min(-30)), "OPEN");
  assert.strictEqual(live.stateOf(w, true, min(-60)), "OPEN");
  assert.strictEqual(live.stateOf(w, true, min(-61)), "UPCOMING");
  assert.strictEqual(live.stateOf(w, false, min(150)), "OPEN");
  assert.strictEqual(live.stateOf(w, false, min(151)), "ENDED");
});

// ── Start / end class (tracked for pay) and Zoom classes ─────────────────
test("the lecturer starts a class from 15 min before; the time is recorded once", async () => {
  // class 100 starts at +20 min, so Start opens at +5 min
  await rejects(live.startClass(lecturer, 100, min(4)), 409, /You can start this class from/);
  const first = await live.startClass(lecturer, 100, min(10));
  assert.strictEqual(first.actualStartAt.getTime(), min(10).getTime());
  const again = await live.startClass(lecturer, 100, min(15));
  assert.strictEqual(again.actualStartAt.getTime(), min(10).getTime(), "a second press keeps the first time");
  assert.strictEqual(db.sessions.find((s) => s.sessionId === 100).startedByUserId, lecturer.userId);
});

test("end is recorded once and needs a start; others cannot start or end", async () => {
  await rejects(live.endClass(lecturer, 100, NOW), 409, /not been started/);
  await rejects(live.startClass(otherLecturer, 100, min(10)), 403);
  await rejects(live.startClass(student, 100, min(10)), 403);
  await live.startClass(lecturer, 100, min(10));
  const ended = await live.endClass(lecturer, 100, min(120));
  assert.strictEqual(ended.actualEndAt.getTime(), min(120).getTime());
  const again = await live.endClass(lecturer, 100, min(130));
  assert.strictEqual(again.actualEndAt.getTime(), min(120).getTime());
});

test("a class whose time has passed cannot be started (the coordinator records it)", async () => {
  await rejects(live.startClass(lecturer, 102, NOW), 410);
});

test("a Zoom class: the lecturer gets the link on Start; students are told to use WhatsApp", async () => {
  db.sessions.find((s) => s.sessionId === 100).liveUrl = "https://zoom.us/j/123";
  const started = await live.startClass(lecturer, 100, min(10));
  assert.strictEqual(started.mode, "zoom");
  assert.strictEqual(started.zoomUrl, "https://zoom.us/j/123");
  await rejects(live.joinAsUser(student, "course-session", 100, NOW), 409, /WhatsApp/);
});

// ── Runner ────────────────────────────────────────────────────────────────
(async () => {
  let failed = 0;
  for (const t of tests) {
    resetDb();
    resetDaily();
    lockedStudents.clear();
    passRevoked = false;
    passWorkshopId = 200;
    try {
      await t.fn();
      console.log(`  ✓ ${t.name}`);
    } catch (err) {
      failed += 1;
      console.error(`  ✗ ${t.name}\n    ${err.stack || err.message}`);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} live classroom tests passed`);
  process.exit(failed ? 1 : 0);
})();
