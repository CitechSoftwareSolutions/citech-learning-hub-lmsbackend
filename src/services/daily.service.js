const { DAILY } = require("../config/env");
const { AppError } = require("../utils/errors");

/**
 * Thin client for the Daily REST API (https://docs.daily.co/reference/rest-api).
 *
 * The LMS never hands out a Daily room URL on its own: every room is private and
 * can only be entered with a meeting token issued by this backend after it has
 * checked who the person is and that they may join. Rooms are created on first
 * use and switch themselves off (eject everyone) when their window closes.
 */

const REQUEST_TIMEOUT_MS = 10000;

function isConfigured() {
  return Boolean(DAILY.API_KEY);
}

function assertConfigured() {
  if (!isConfigured()) {
    throw new AppError("The live classroom is not set up yet. Add DAILY_API_KEY to the backend settings.", 503);
  }
}

async function dailyRequest(method, path, body) {
  assertConfigured();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(`${DAILY.API_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${DAILY.API_KEY}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    console.error(`[daily] ${method} ${path} failed:`, err.message);
    throw new AppError("Could not reach the live classroom service. Please try again in a moment.", 502);
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, ok: res.ok, data };
}

const toUnix = (date) => Math.floor(new Date(date).getTime() / 1000);

/**
 * Room settings for a class. Students enter muted with the camera off and can
 * switch both on themselves; the host (owner) can mute or remove anyone.
 */
function roomProperties({ opensAt, expiresAt }) {
  return {
    nbf: toUnix(opensAt),
    exp: toUnix(expiresAt),
    eject_at_room_exp: true,
    ...(DAILY.MAX_PARTICIPANTS ? { max_participants: DAILY.MAX_PARTICIPANTS } : {}),
    enable_chat: true,
    enable_advanced_chat: true,
    enable_screenshare: true,
    enable_prejoin_ui: true,
    enable_people_ui: true,
    enable_hand_raising: true,
    enable_emoji_reactions: true,
    start_audio_off: true,
    start_video_off: true,
  };
}

/**
 * Make sure a private room with this name exists and its open/close window is current
 * (an admin may have moved the class). Returns the room URL.
 */
async function ensureRoom(name, window) {
  const properties = roomProperties(window);

  const existing = await dailyRequest("GET", `/rooms/${encodeURIComponent(name)}`);
  if (existing.ok) {
    const config = existing.data?.config || {};
    if (config.nbf !== properties.nbf || config.exp !== properties.exp) {
      const updated = await dailyRequest("POST", `/rooms/${encodeURIComponent(name)}`, {
        privacy: "private",
        properties,
      });
      if (!updated.ok) throw dailyError("update the classroom", updated);
    }
    return existing.data.url;
  }
  if (existing.status !== 404) throw dailyError("open the classroom", existing);

  const created = await dailyRequest("POST", "/rooms", { name, privacy: "private", properties });
  if (created.ok) return created.data.url;
  // Two people opening the class at the same moment both find no room and both create it:
  // the second create fails with "already exists", so use the room the first one made.
  if (/already exists/i.test(String(created.data?.info || created.data?.error || ""))) {
    const again = await dailyRequest("GET", `/rooms/${encodeURIComponent(name)}`);
    if (again.ok) return again.data.url;
  }
  throw dailyError("create the classroom", created);
}

/**
 * A meeting token for one person and one room.
 * Hosts are room owners: they can mute/remove participants, record, and stream.
 * Nobody else can record.
 */
async function createMeetingToken({ roomName, userName, userId, isHost, expiresAt }) {
  const properties = {
    room_name: roomName,
    user_name: String(userName || "Participant").slice(0, 100),
    user_id: String(userId).slice(0, 36),
    is_owner: Boolean(isHost),
    exp: toUnix(expiresAt),
    eject_at_token_exp: true,
    start_audio_off: true,
    start_video_off: true,
  };
  if (isHost) {
    properties.enable_recording = "cloud";
  } else {
    properties.enable_recording_ui = false;
  }

  const res = await dailyRequest("POST", "/meeting-tokens", { properties });
  if (!res.ok || !res.data?.token) throw dailyError("let you in", res);
  return res.data.token;
}

function dailyError(action, res) {
  const info = res.data?.info || res.data?.error || `status ${res.status}`;
  console.error(`[daily] could not ${action}:`, info);
  return new AppError(`The live classroom service could not ${action}. Please try again shortly.`, 502);
}

/** Room names are deterministic so the same class always lands in the same room */
function roomName(kind, id) {
  const prefix = DAILY.ROOM_PREFIX;
  return `${prefix}-${kind === "workshop" ? "ws" : "cs"}-${id}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
}

module.exports = {
  isConfigured,
  ensureRoom,
  createMeetingToken,
  roomName,
  roomProperties,
};
