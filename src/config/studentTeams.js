/**
 * Student teams: the format a student attends (Online / Physical) combined with
 * how they are taught (Individual / Group). Each enrollment belongs to one team;
 * a material can be aimed at any mix of teams.
 */

const STUDENT_TEAMS = ["ONLINE_INDIVIDUAL", "ONLINE_GROUP", "PHYSICAL_INDIVIDUAL", "PHYSICAL_GROUP"];

// Enrollments made before teams existed were online group students.
const DEFAULT_STUDENT_TEAM = "ONLINE_GROUP";

function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

/**
 * Normalize one team value, e.g. "online_group" -> "ONLINE_GROUP".
 * @param {unknown} value
 * @returns {string}
 */
function normalizeTeam(value) {
  const upper = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!STUDENT_TEAMS.includes(upper)) {
    throw httpError(`Invalid team '${value}'. Allowed values: ${STUDENT_TEAMS.join(", ")}`);
  }
  return upper;
}

/**
 * Normalize a material audience: the teams that may see it.
 *
 * Accepts an array, a JSON array string or a comma-separated string, since
 * materials arrive as multipart form data. An empty audience, or one naming
 * every team, is stored as [] which means "every student of the batch".
 *
 * @param {unknown} value
 * @returns {string[]}
 */
function normalizeAudienceTeams(value) {
  if (value === undefined || value === null || value === "") return [];

  let list = value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("[")) {
      try {
        list = JSON.parse(trimmed);
      } catch {
        throw httpError("audienceTeams must be a list of teams");
      }
    } else {
      list = trimmed.split(",");
    }
  }
  if (!Array.isArray(list)) {
    throw httpError("audienceTeams must be a list of teams");
  }

  const teams = [...new Set(list.filter((t) => !(typeof t === "string" && t.trim() === "")).map(normalizeTeam))];
  if (teams.length === STUDENT_TEAMS.length) return [];
  // Stable order keeps stored values and comparisons predictable
  return STUDENT_TEAMS.filter((t) => teams.includes(t));
}

module.exports = {
  STUDENT_TEAMS,
  DEFAULT_STUDENT_TEAM,
  normalizeTeam,
  normalizeAudienceTeams,
};
