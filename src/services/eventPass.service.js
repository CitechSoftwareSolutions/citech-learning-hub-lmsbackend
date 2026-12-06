const crypto = require("crypto");
const prisma = require("../config/db");
const { WEBSITE_URL } = require("../config/env");
const { AppError, BadRequestError } = require("../utils/errors");

/**
 * Personal session links ("passes") for guests of online workshops and mock exams.
 *
 * A guest who booked from the public website has no LMS account. Instead of a
 * login they get a link in their confirmation email, /join/<token>. The token
 * identifies their booking, so opening the link identifies them automatically.
 * It gives access to nothing but that one session: no LMS token is ever issued.
 *
 * - Only a SHA-256 hash of the token is stored. A lost link is replaced by
 *   issuing a new one, which switches the old one off.
 * - The link works until shortly after the session ends, then switches itself
 *   off. Admins can also switch it off (and on again). Nothing is ever deleted.
 * - The session's join link is only handed out from 30 minutes before the start.
 */

const KINDS = {
  workshop: { prefix: "w", delegate: "workshopBooking", relation: "workshop", urlPath: "workshops", label: "workshop" },
  mock_exam: { prefix: "m", delegate: "mockExamBooking", relation: "mockExam", urlPath: "mock-exams", label: "mock exam" },
};

const OPENS_BEFORE_MS = 30 * 60 * 1000;
const GRACE_AFTER_END_MS = 30 * 60 * 1000;
const DEFAULT_DURATION_MS = 3 * 60 * 60 * 1000;
/** Do not rewrite "last opened" more often than this */
const OPENED_WRITE_INTERVAL_MS = 5 * 60 * 1000;
/** A guest may ask for their link again no more often than this */
const RESEND_MIN_INTERVAL_MS = 2 * 60 * 1000;
const TOKEN_PATTERN = /^([wm])_([A-Za-z0-9_-]{24,64})$/;

class PassError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

function kindConfig(kind) {
  const config = KINDS[kind];
  if (!config) throw new Error(`Unknown event kind: ${kind}`);
  return config;
}

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

/** A fresh secret token for a booking of this kind, and the hash that is stored */
function generateToken(kind) {
  const { prefix } = kindConfig(kind);
  const token = `${prefix}_${crypto.randomBytes(24).toString("base64url")}`;
  return { token, hash: hashToken(token) };
}

const passUrl = (token) => `${WEBSITE_URL}/join/${token}`;

/** The start of an event: workshops call it startsAt, mock exams examDate */
function startOf(kind, event) {
  return new Date(kind === "workshop" ? event.startsAt : event.examDate);
}

/**
 * When a session's link opens and stops working.
 * @returns {{startsAt: Date, endsAt: Date, opensAt: Date, expiresAt: Date}}
 */
function eventWindow(kind, event) {
  const startsAt = startOf(kind, event);
  const endsAt = event.endsAt ? new Date(event.endsAt) : new Date(startsAt.getTime() + DEFAULT_DURATION_MS);
  return {
    startsAt,
    endsAt,
    opensAt: new Date(startsAt.getTime() - OPENS_BEFORE_MS),
    expiresAt: new Date(endsAt.getTime() + GRACE_AFTER_END_MS),
  };
}

/** The end time an admin enters: a valid date, or empty to use the default length */
function parseEndsAt(value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new BadRequestError("End date and time must be a valid date");
  return date;
}

function assertEndsAfterStart(startsAt, endsAt) {
  if (endsAt && new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
    throw new BadRequestError("The end time must be after the start time");
  }
}

/** Optional link to join an online session: http(s) only */
function parseJoinUrl(value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const text = String(value).trim();
  if (text.length > 500) throw new BadRequestError("Join link must be at most 500 characters");
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new BadRequestError("Join link must be a valid web address");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new BadRequestError("Join link must start with http:// or https://");
  }
  return url.toString();
}

/** Whether a guest asked for their link again too soon after the last one was issued */
function resendTooSoon(booking, now = new Date()) {
  return Boolean(booking.passIssuedAt) && now.getTime() - new Date(booking.passIssuedAt).getTime() < RESEND_MIN_INTERVAL_MS;
}

/**
 * An online session has a join link or is held in the built-in live classroom; an online exam is
 * answered in the system. All of them need a pass.
 */
const isOnline = (event) => Boolean(event && (event.joinUrl || event.onlineExam || event.liveRoomEnabled));

/**
 * Guests who booked from the website get a pass; LMS students use their own login to join a
 * session. An online exam is taken through the pass, so every paid booking gets one.
 */
function isPassEligible(booking, event) {
  return booking.status === "PAID" && isOnline(event) && (booking.source === "WEBSITE" || Boolean(event.onlineExam));
}

/** What an admin sees about a booking's pass (never the token) */
function adminPassView(kind, booking, event, now = new Date()) {
  const window = eventWindow(kind, event);
  let status = "NONE";
  if (booking.passTokenHash) {
    if (booking.passRevokedAt) status = "DEACTIVATED";
    else if (now.getTime() > window.expiresAt.getTime()) status = "EXPIRED";
    else status = "ACTIVE";
  }
  return {
    eligible: isPassEligible(booking, event),
    status,
    issuedAt: booking.passIssuedAt ?? null,
    revokedAt: booking.passRevokedAt ?? null,
    lastOpenedAt: booking.passLastOpenedAt ?? null,
    expiresAt: window.expiresAt,
  };
}

/**
 * Give a booking a new pass, switching off any earlier one.
 * @returns {Promise<{token: string, url: string}>}
 */
async function issuePass(kind, bookingId, db = prisma, now = new Date()) {
  const { delegate } = kindConfig(kind);
  const { token, hash } = generateToken(kind);
  await db[delegate].update({
    where: { bookingId },
    data: { passTokenHash: hash, passIssuedAt: now, passRevokedAt: null },
  });
  return { token, url: passUrl(token) };
}

/** Switch a pass off (admin). Kept in the database; can be switched back on. */
async function setRevoked(kind, bookingId, revoked, db = prisma, now = new Date()) {
  const { delegate } = kindConfig(kind);
  return db[delegate].update({
    where: { bookingId },
    data: { passRevokedAt: revoked ? now : null },
  });
}

function posterPath(kind, event) {
  if (!event.posterImageKey) return null;
  const id = kind === "workshop" ? event.workshopId : event.mockExamId;
  const version = crypto.createHash("sha1").update(event.posterImageKey).digest("hex").slice(0, 10);
  return `/api/public/${kindConfig(kind).urlPath}/${id}/poster?v=${version}`;
}

/**
 * What the guest page may know about a pass: who they are and the one session.
 * The join link is included only while the session is open to join.
 * Pure: takes the booking with its event.
 */
function buildPublicView(kind, booking, event, now = new Date()) {
  const window = eventWindow(kind, event);
  let state;
  if (booking.passRevokedAt) state = "DEACTIVATED";
  else if (now.getTime() > window.expiresAt.getTime()) state = "ENDED";
  else if (now.getTime() >= window.opensAt.getTime()) state = "LIVE";
  else state = "UPCOMING";

  return {
    state,
    kind,
    participant: {
      firstName: booking.firstName,
      lastName: booking.lastName,
      email: booking.email,
      slotNumber: booking.slotNumber,
    },
    event: {
      title: event.title,
      description: event.description,
      venue: event.venue,
      startsAt: window.startsAt,
      endsAt: window.endsAt,
      posterUrl: posterPath(kind, event),
    },
    /** When the join link appears (30 minutes before the start) */
    opensAt: window.opensAt,
    joinUrl: state === "LIVE" ? event.joinUrl : null,
    /** Whether the session has a link to join at all (the link itself is only given while it is open) */
    hasJoinLink: Boolean(event.joinUrl || event.liveRoomEnabled),
    /** Held in the built-in live classroom: the guest page joins it through /live-join */
    liveRoom: Boolean(event.liveRoomEnabled),
  };
}

/**
 * Find the booking and event behind a token, without side effects. Null for anything that is
 * not a valid, paid pass, so a made-up and an unknown link look the same.
 */
async function loadPass(token, db = prisma, now = new Date()) {
  const match = TOKEN_PATTERN.exec(String(token || ""));
  if (!match) return null;
  const kind = match[1] === "w" ? "workshop" : "mock_exam";
  const { delegate, relation } = kindConfig(kind);

  const booking = await db[delegate].findUnique({
    where: { passTokenHash: hashToken(token) },
    include: { [relation]: true },
  });
  const event = booking && booking[relation];
  if (!booking || !event || booking.status !== "PAID") return null;

  return { kind, booking, event, window: eventWindow(kind, event), state: buildPublicView(kind, booking, event, now).state };
}

/** Note that the guest opened their link (at most every few minutes, and never for a switched-off link) */
function recordVisit(loaded, db = prisma, now = new Date()) {
  const { kind, booking, state } = loaded;
  const lastOpened = booking.passLastOpenedAt ? new Date(booking.passLastOpenedAt).getTime() : 0;
  if (state === "DEACTIVATED" || now.getTime() - lastOpened <= OPENED_WRITE_INTERVAL_MS) return;
  // Telling the admin the guest opened their link is a courtesy: never fail the page over it
  db[kindConfig(kind).delegate]
    .update({ where: { bookingId: booking.bookingId }, data: { passLastOpenedAt: now } })
    .catch((err) => console.error("[event-pass] could not record the visit:", err.message));
}

/**
 * Open a pass by its token: what the guest page may know. Returns null for anything that
 * is not a valid link.
 */
async function resolvePass(token, db = prisma, now = new Date()) {
  const loaded = await loadPass(token, db, now);
  if (!loaded) return null;
  recordVisit(loaded, db, now);
  return buildPublicView(loaded.kind, loaded.booking, loaded.event, now);
}

module.exports = {
  KINDS,
  PassError,
  AppError,
  parseEndsAt,
  assertEndsAfterStart,
  parseJoinUrl,
  resendTooSoon,
  OPENS_BEFORE_MS,
  GRACE_AFTER_END_MS,
  DEFAULT_DURATION_MS,
  generateToken,
  hashToken,
  passUrl,
  eventWindow,
  isOnline,
  isPassEligible,
  adminPassView,
  issuePass,
  setRevoked,
  buildPublicView,
  loadPass,
  recordVisit,
  resolvePass,
};
