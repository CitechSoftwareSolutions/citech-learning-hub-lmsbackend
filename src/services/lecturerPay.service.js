const prisma = require("../config/db");
const { BadRequestError, NotFoundError } = require("../utils/errors");

/**
 * Lecturer pay. A lecturer is paid in one of two ways, set from a date onwards
 * (LecturerPayRate):
 *   HOURLY        - every hour of class they taught × their hourly rate
 *   REVENUE_SHARE - a percentage of the money collected from students of the batches they teach
 *
 * Which rate applies is decided per item: the rate in force on the day of the class (hourly) or
 * on the day the student paid (revenue share). So a new rate never changes past earnings.
 *
 * A class counts once the lecturer has pressed Start and End class (or the admin has entered
 * the times); its length is the real time between the two. Past classes without those times are
 * listed for the admin to fill in. A class is paid to, in order: the lecturer the admin chose for
 * it; the lecturer who pressed Start; the lecturer who hosted its live room; the batch's only
 * lecturer. With none of those it is listed as "needs a lecturer".
 *
 * Revenue is every successful student payment of the batch. A lecturer teaches a batch when they
 * are assigned to it, or to its whole course.
 *
 * The balance is everything earned minus everything paid out, regardless of the period shown.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const EPOCH = new Date(0);
/** A class is flagged as missing its start or end this long after its scheduled end */
const MARK_GRACE_MS = 60 * 60 * 1000;

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (d) => (d === null || d === undefined ? null : Number(d));

function parseId(value, label = "id") {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestError(`Invalid ${label}`);
  return id;
}

/** Optional yyyy-mm-dd period; `to` is inclusive of that whole day */
function parsePeriod(query = {}) {
  const parse = (v, label) => {
    if (v === undefined || v === null || v === "") return null;
    const d = new Date(String(v).length === 10 ? `${v}T00:00:00` : v);
    if (Number.isNaN(d.getTime())) throw new BadRequestError(`Invalid ${label} date`);
    return d;
  };
  const from = parse(query.from, "from");
  const toDay = parse(query.to, "to");
  const to = toDay ? new Date(toDay.getTime() + (String(query.to).length === 10 ? DAY_MS : 0)) : null;
  if (from && to && from >= to) throw new BadRequestError("The period must end after it starts");
  return { from, to };
}

const inPeriod = (date, { from, to }) => (!from || date >= from) && (!to || date < to);

/** The rate in force at `date` from a lecturer's rates (any order) */
function rateAt(rates, date) {
  let best = null;
  for (const r of rates) {
    if (r.effectiveFrom <= date && (!best || r.effectiveFrom > best.effectiveFrom || (r.effectiveFrom.getTime() === best.effectiveFrom.getTime() && r.rateId > best.rateId))) {
      best = r;
    }
  }
  return best;
}

function formatRate(r) {
  if (!r) return null;
  return {
    rateId: r.rateId,
    payType: r.payType,
    hourlyRate: num(r.hourlyRate),
    revenuePercent: num(r.revenuePercent),
    currencyCode: r.currencyCode,
    effectiveFrom: r.effectiveFrom.getTime() === EPOCH.getTime() ? null : r.effectiveFrom,
    note: r.note,
    createdAt: r.createdAt,
  };
}

function addTo(map, currency, amount) {
  map[currency] = round2((map[currency] || 0) + amount);
}

/**
 * Loads everything needed to work out pay, for one lecturer or all of them.
 * Returns the raw pieces; `buildStatement` turns them into one lecturer's statement.
 */
async function loadPayData(instructorIds = null) {
  const instructorWhere = instructorIds ? { instructorId: { in: instructorIds } } : {};
  const [instructors, allAssignments] = await Promise.all([
    prisma.instructor.findMany({
      where: instructorWhere,
      include: {
        user: { select: { userId: true, fullName: true, email: true, status: true } },
        payRates: true,
        payouts: { orderBy: { paidOn: "desc" } },
      },
      orderBy: { user: { fullName: "asc" } },
    }),
    // Every assignment (not only these lecturers'), to know who a batch's only lecturer is
    prisma.lecturerAssignment.findMany({ select: { instructorId: true, courseId: true, batchId: true } }),
  ]);

  const batches = await prisma.batch.findMany({
    select: {
      batchId: true,
      batchName: true,
      courseId: true,
      course: { select: { courseName: true, currencyCode: true } },
    },
  });
  const batchById = new Map(batches.map((b) => [b.batchId, b]));

  // Lecturers of every batch (batch assignments plus whole-course assignments)
  const lecturersOfBatch = new Map(batches.map((b) => [b.batchId, new Set()]));
  for (const a of allAssignments) {
    if (a.batchId) lecturersOfBatch.get(a.batchId)?.add(a.instructorId);
    else for (const b of batches) if (b.courseId === a.courseId) lecturersOfBatch.get(b.batchId).add(a.instructorId);
  }

  const now = new Date();
  // Classes that were held (both times recorded), and past ones still missing a time
  const sessions = await prisma.courseSession.findMany({
    where: {
      status: { not: "CANCELLED" },
      OR: [{ actualStartAt: { not: null } }, { scheduledEndAt: { lte: now } }],
    },
    select: {
      sessionId: true,
      batchId: true,
      sessionNumber: true,
      title: true,
      scheduledStartAt: true,
      scheduledEndAt: true,
      actualStartAt: true,
      actualEndAt: true,
      startedByUserId: true,
      instructorId: true,
    },
    orderBy: { scheduledStartAt: "asc" },
  });

  // Who hosted each class's live room (the first lecturer to open it as host)
  const hostJoins = sessions.length
    ? await prisma.liveRoomJoin.findMany({
        where: { courseSessionId: { in: sessions.map((s) => s.sessionId) }, isHost: true, userId: { not: null } },
        select: { courseSessionId: true, userId: true, joinedAt: true },
        orderBy: { joinedAt: "asc" },
      })
    : [];
  const instructorByUser = new Map(
    (await prisma.instructor.findMany({ select: { instructorId: true, userId: true } })).map((i) => [i.userId, i.instructorId])
  );
  const hostOfSession = new Map();
  for (const j of hostJoins) {
    const iid = instructorByUser.get(j.userId);
    if (iid && !hostOfSession.has(j.courseSessionId)) hostOfSession.set(j.courseSessionId, iid);
  }

  const describe = (s) => {
    const batch = batchById.get(s.batchId);
    return {
      sessionId: s.sessionId,
      batchId: s.batchId,
      batchName: batch?.batchName ?? null,
      courseName: batch?.course?.courseName ?? null,
      sessionNumber: s.sessionNumber,
      title: s.title,
      scheduledStartAt: s.scheduledStartAt,
      scheduledEndAt: s.scheduledEndAt,
      actualStartAt: s.actualStartAt,
      actualEndAt: s.actualEndAt,
    };
  };
  const overdue = (s) => now - s.scheduledEndAt > MARK_GRACE_MS;
  // Past classes nobody started, and started classes nobody ended
  const missingTimes = sessions
    .filter((s) => (!s.actualStartAt && overdue(s)) || (s.actualStartAt && !s.actualEndAt && overdue(s)))
    .map((s) => ({ ...describe(s), problem: s.actualStartAt ? "NOT_ENDED" : "NOT_STARTED" }));

  const classes = sessions.filter((s) => s.actualStartAt && s.actualEndAt).map((s) => {
    const only = [...(lecturersOfBatch.get(s.batchId) || [])];
    const starter = s.startedByUserId ? instructorByUser.get(s.startedByUserId) : null;
    let paidTo = null;
    let reason = null;
    if (s.instructorId) [paidTo, reason] = [s.instructorId, "CHOSEN"];
    else if (starter) [paidTo, reason] = [starter, "STARTED"];
    else if (hostOfSession.has(s.sessionId)) [paidTo, reason] = [hostOfSession.get(s.sessionId), "HOSTED"];
    else if (only.length === 1) [paidTo, reason] = [only[0], "ONLY_LECTURER"];
    return {
      ...describe(s),
      startAt: s.actualStartAt,
      endAt: s.actualEndAt,
      hours: round2((s.actualEndAt - s.actualStartAt) / 3600000),
      paidTo,
      reason,
      batchLecturerIds: only,
    };
  });

  const payments = await prisma.payment.findMany({
    where: { status: "SUCCESS" },
    select: { amount: true, paidAt: true, enrollment: { select: { batchId: true } } },
  });

  return { instructors, batchById, lecturersOfBatch, classes, missingTimes, payments };
}

/** One lecturer's statement for a period (all time when from/to are empty) */
function buildStatement(instructor, data, period) {
  const { batchById, lecturersOfBatch, classes, payments } = data;
  const rates = instructor.payRates;
  const id = instructor.instructorId;
  const earnedAll = {};
  const earnedPeriod = {};
  const missingRate = { classes: 0, payments: 0 };

  // Hourly: classes paid to this lecturer while an hourly rate was in force
  const hourly = [];
  for (const c of classes) {
    if (c.paidTo !== id) continue;
    const rate = rateAt(rates, c.startAt);
    if (!rate) {
      if (inPeriod(c.startAt, period)) missingRate.classes += 1;
      continue;
    }
    if (rate.payType !== "HOURLY") continue;
    const amount = round2(c.hours * num(rate.hourlyRate));
    addTo(earnedAll, rate.currencyCode, amount);
    if (!inPeriod(c.startAt, period)) continue;
    addTo(earnedPeriod, rate.currencyCode, amount);
    hourly.push({
      sessionId: c.sessionId,
      batchId: c.batchId,
      batchName: c.batchName,
      courseName: c.courseName,
      sessionNumber: c.sessionNumber,
      title: c.title,
      startAt: c.startAt,
      endAt: c.endAt,
      scheduledStartAt: c.scheduledStartAt,
      scheduledEndAt: c.scheduledEndAt,
      hours: c.hours,
      hourlyRate: num(rate.hourlyRate),
      amount,
      currencyCode: rate.currencyCode,
      reason: c.reason,
    });
  }

  // Revenue share: payments into batches this lecturer teaches, while a share was in force
  const shareByBatch = new Map();
  for (const p of payments) {
    const batchId = p.enrollment?.batchId;
    if (!batchId || !lecturersOfBatch.get(batchId)?.has(id)) continue;
    const rate = rateAt(rates, p.paidAt);
    if (!rate) {
      if (inPeriod(p.paidAt, period)) missingRate.payments += 1;
      continue;
    }
    if (rate.payType !== "REVENUE_SHARE") continue;
    const batch = batchById.get(batchId);
    const currency = batch?.course?.currencyCode || rate.currencyCode;
    const collected = num(p.amount);
    const amount = round2((collected * num(rate.revenuePercent)) / 100);
    addTo(earnedAll, currency, amount);
    if (!inPeriod(p.paidAt, period)) continue;
    addTo(earnedPeriod, currency, amount);
    const row = shareByBatch.get(batchId) || {
      batchId,
      batchName: batch?.batchName ?? null,
      courseName: batch?.course?.courseName ?? null,
      currencyCode: currency,
      collected: 0,
      payments: 0,
      percents: new Set(),
      amount: 0,
    };
    row.collected = round2(row.collected + collected);
    row.payments += 1;
    row.percents.add(num(rate.revenuePercent));
    row.amount = round2(row.amount + amount);
    shareByBatch.set(batchId, row);
  }
  const revenueShare = [...shareByBatch.values()]
    .map((r) => ({ ...r, percents: [...r.percents].sort((a, b) => a - b) }))
    .sort((a, b) => (a.courseName || "").localeCompare(b.courseName || "") || (a.batchName || "").localeCompare(b.batchName || ""));

  const paidAll = {};
  const paidPeriod = {};
  for (const p of instructor.payouts) {
    addTo(paidAll, p.currencyCode, num(p.amount));
    if (inPeriod(p.paidOn, period)) addTo(paidPeriod, p.currencyCode, num(p.amount));
  }
  const balance = {};
  for (const c of new Set([...Object.keys(earnedAll), ...Object.keys(paidAll)])) {
    balance[c] = round2((earnedAll[c] || 0) - (paidAll[c] || 0));
  }

  const current = rateAt(rates, new Date());
  return {
    instructorId: id,
    fullName: instructor.user.fullName,
    email: instructor.user.email,
    status: instructor.user.status,
    currentRate: formatRate(current),
    hasFutureRate: rates.some((r) => r.effectiveFrom > new Date()),
    period: { from: period.from, to: period.to },
    hours: round2(hourly.reduce((sum, h) => sum + h.hours, 0)),
    hourly,
    revenueShare,
    earned: earnedPeriod,
    paidOut: paidPeriod,
    earnedAllTime: earnedAll,
    paidAllTime: paidAll,
    balance,
    missingRate,
  };
}

/** Classes in the period that nobody will be paid for until the admin picks a lecturer */
function unassignedClasses(data, period) {
  return data.classes
    .filter((c) => !c.paidTo && inPeriod(c.startAt, period))
    .map((c) => ({
      sessionId: c.sessionId,
      batchId: c.batchId,
      batchName: c.batchName,
      courseName: c.courseName,
      sessionNumber: c.sessionNumber,
      title: c.title,
      startAt: c.startAt,
      endAt: c.endAt,
      hours: c.hours,
    }));
}

/** Past classes in the period that are missing their start or end time */
function classesMissingTimes(data, period) {
  return (data.missingTimes || []).filter((c) => inPeriod(c.actualStartAt || c.scheduledStartAt, period));
}

async function getSummary(query = {}) {
  const period = parsePeriod(query);
  const data = await loadPayData();
  const lecturers = data.instructors.map((i) => {
    const s = buildStatement(i, data, period);
    return {
      instructorId: s.instructorId,
      fullName: s.fullName,
      email: s.email,
      status: s.status,
      currentRate: s.currentRate,
      hours: s.hours,
      classes: s.hourly.length,
      earned: s.earned,
      paidOut: s.paidOut,
      balance: s.balance,
      missingRate: s.missingRate,
    };
  });
  const totals = { earned: {}, paidOut: {}, balance: {} };
  for (const l of lecturers) {
    for (const key of Object.keys(totals)) for (const [c, v] of Object.entries(l[key])) addTo(totals[key], c, v);
  }
  return {
    period: { from: period.from, to: period.to },
    lecturers,
    totals,
    unassignedClasses: unassignedClasses(data, period),
    classesMissingTimes: classesMissingTimes(data, period),
  };
}

async function requireInstructor(instructorId) {
  const id = parseId(instructorId, "lecturer id");
  const found = await prisma.instructor.findUnique({ where: { instructorId: id }, select: { instructorId: true } });
  if (!found) throw new NotFoundError("Lecturer not found");
  return id;
}

/** Full statement, plus the rate history and payouts (admin) */
async function getStatement(instructorId, query = {}) {
  const id = await requireInstructor(instructorId);
  const period = parsePeriod(query);
  const data = await loadPayData([id]);
  const instructor = data.instructors[0];
  return {
    ...buildStatement(instructor, data, period),
    rates: [...instructor.payRates]
      .sort((a, b) => b.effectiveFrom - a.effectiveFrom || b.rateId - a.rateId)
      .map(formatRate),
    payouts: instructor.payouts.map((p) => ({
      payoutId: p.payoutId,
      amount: num(p.amount),
      currencyCode: p.currencyCode,
      paidOn: p.paidOn,
      method: p.method,
      reference: p.reference,
      note: p.note,
    })),
  };
}

/** The signed-in lecturer's own statement */
async function getMyStatement(userId, query = {}) {
  const instructor = await prisma.instructor.findUnique({ where: { userId }, select: { instructorId: true } });
  if (!instructor) throw new NotFoundError("Lecturer profile not found");
  const statement = await getStatement(instructor.instructorId, query);
  // Lecturers see their payouts but not the admin's notes on them or on rates
  return {
    ...statement,
    rates: statement.rates.map(({ note, ...r }) => r),
    payouts: statement.payouts.map(({ note, ...p }) => p),
  };
}

function cleanText(value, max = 300) {
  const text = value === undefined || value === null ? "" : String(value).trim();
  if (text.length > max) throw new BadRequestError(`Text must be at most ${max} characters`);
  return text || null;
}

function parseDateOnly(value, label) {
  if (value === undefined || value === null || value === "") return null;
  const d = new Date(String(value).length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(d.getTime())) throw new BadRequestError(`Invalid ${label}`);
  return d;
}

function parseCurrency(value) {
  const code = String(value || "LKR").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw new BadRequestError("Currency must be a 3-letter code such as LKR");
  return code;
}

/**
 * Set how a lecturer is paid. Without effectiveFrom the rate applies to all past and future
 * work that has no later rate; with it, from that day on.
 */
async function addRate(instructorId, body = {}, adminUserId = null) {
  const id = await requireInstructor(instructorId);
  const payType = String(body.payType || "").toUpperCase();
  if (!["HOURLY", "REVENUE_SHARE"].includes(payType)) throw new BadRequestError("Choose hourly or revenue share");
  let hourlyRate = null;
  let revenuePercent = null;
  if (payType === "HOURLY") {
    hourlyRate = Number(body.hourlyRate);
    if (!Number.isFinite(hourlyRate) || hourlyRate <= 0 || hourlyRate > 10000000) {
      throw new BadRequestError("Enter the amount paid per hour");
    }
  } else {
    revenuePercent = Number(body.revenuePercent);
    if (!Number.isFinite(revenuePercent) || revenuePercent <= 0 || revenuePercent > 100) {
      throw new BadRequestError("Enter a percentage between 0 and 100");
    }
  }
  const effectiveFrom = parseDateOnly(body.effectiveFrom, "start date") || EPOCH;
  const rate = await prisma.lecturerPayRate.create({
    data: {
      instructorId: id,
      payType,
      hourlyRate: hourlyRate === null ? null : round2(hourlyRate),
      revenuePercent: revenuePercent === null ? null : round2(revenuePercent),
      currencyCode: parseCurrency(body.currencyCode),
      effectiveFrom,
      note: cleanText(body.note),
      createdBy: adminUserId,
    },
  });
  return formatRate(rate);
}

async function deleteRate(rateId) {
  const id = parseId(rateId, "rate id");
  const found = await prisma.lecturerPayRate.findUnique({ where: { rateId: id }, select: { rateId: true } });
  if (!found) throw new NotFoundError("Rate not found");
  await prisma.lecturerPayRate.delete({ where: { rateId: id } });
  return { rateId: id };
}

async function addPayout(instructorId, body = {}, adminUserId = null) {
  const id = await requireInstructor(instructorId);
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000000) throw new BadRequestError("Enter the amount paid");
  const paidOn = parseDateOnly(body.paidOn, "payment date") || new Date();
  const payout = await prisma.lecturerPayout.create({
    data: {
      instructorId: id,
      amount: round2(amount),
      currencyCode: parseCurrency(body.currencyCode),
      paidOn,
      method: cleanText(body.method, 60),
      reference: cleanText(body.reference, 120),
      note: cleanText(body.note),
      createdBy: adminUserId,
    },
  });
  return { payoutId: payout.payoutId, amount: num(payout.amount), currencyCode: payout.currencyCode, paidOn: payout.paidOn };
}

async function deletePayout(payoutId) {
  const id = parseId(payoutId, "payout id");
  const found = await prisma.lecturerPayout.findUnique({ where: { payoutId: id }, select: { payoutId: true } });
  if (!found) throw new NotFoundError("Payout not found");
  await prisma.lecturerPayout.delete({ where: { payoutId: id } });
  return { payoutId: id };
}

/** Choose who is paid for a class (null = automatic: the host, or the batch's only lecturer) */
async function setClassLecturer(sessionId, body = {}) {
  const id = parseId(sessionId, "class id");
  const session = await prisma.courseSession.findUnique({ where: { sessionId: id }, select: { sessionId: true } });
  if (!session) throw new NotFoundError("Class not found");
  let instructorId = null;
  if (body.instructorId !== null && body.instructorId !== undefined && body.instructorId !== "") {
    instructorId = await requireInstructor(body.instructorId);
  }
  await prisma.courseSession.update({ where: { sessionId: id }, data: { instructorId } });
  return { sessionId: id, instructorId };
}

/**
 * The admin records or corrects when a class really started and ended (e.g. the lecturer
 * forgot to press Start or End). Both empty clears them.
 */
async function setClassTimes(sessionId, body = {}) {
  const id = parseId(sessionId, "class id");
  const session = await prisma.courseSession.findUnique({ where: { sessionId: id }, select: { sessionId: true, status: true } });
  if (!session) throw new NotFoundError("Class not found");
  const parse = (v, label) => {
    if (v === undefined || v === null || v === "") return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new BadRequestError(`Invalid ${label}`);
    return d;
  };
  const start = parse(body.actualStartAt, "start time");
  const end = parse(body.actualEndAt, "end time");
  if (!start && end) throw new BadRequestError("Enter the start time too");
  if (start && end) {
    if (end <= start) throw new BadRequestError("The end time must be after the start time");
    if (end - start > 12 * 3600000) throw new BadRequestError("A class cannot be longer than 12 hours");
  }
  if (start && start > new Date()) throw new BadRequestError("The start time cannot be in the future");
  const updated = await prisma.courseSession.update({
    where: { sessionId: id },
    data: {
      actualStartAt: start,
      actualEndAt: end,
      ...(start ? {} : { startedByUserId: null }),
      ...(end ? {} : { endedByUserId: null }),
      ...(end && session.status === "SCHEDULED" ? { status: "COMPLETED" } : {}),
    },
    select: { sessionId: true, actualStartAt: true, actualEndAt: true },
  });
  return updated;
}

/** Current rate of every lecturer, for the lecturer list */
async function currentRates() {
  const rates = await prisma.lecturerPayRate.findMany();
  const byInstructor = new Map();
  for (const r of rates) {
    if (!byInstructor.has(r.instructorId)) byInstructor.set(r.instructorId, []);
    byInstructor.get(r.instructorId).push(r);
  }
  const now = new Date();
  const out = new Map();
  for (const [iid, list] of byInstructor) out.set(iid, formatRate(rateAt(list, now)));
  return out;
}

module.exports = {
  getSummary,
  getStatement,
  getMyStatement,
  addRate,
  deleteRate,
  addPayout,
  deletePayout,
  setClassLecturer,
  setClassTimes,
  currentRates,
  // exported for tests
  _internal: { rateAt, buildStatement, parsePeriod, unassignedClasses, classesMissingTimes },
};
