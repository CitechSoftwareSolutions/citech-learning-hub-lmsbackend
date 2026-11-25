/**
 * Telling "the database is unreachable" apart from "the query was wrong".
 *
 * Without this the two are indistinguishable at the controller: both arrive as
 * an error with no statusCode, every catch block falls through to its generic
 * 500, and an outage is reported to the user as "Internal server error during
 * login" while the real cause stays in the server console.
 */

/**
 * Prisma error codes that mean the query never reached a working database.
 * https://www.prisma.io/docs/orm/reference/error-reference
 */
const PRISMA_CONNECTIVITY_CODES = new Set([
  "P1000", // authentication failed
  "P1001", // can't reach database server
  "P1002", // server reached but timed out
  "P1008", // operations timed out
  "P1017", // server has closed the connection
  "P2024", // timed out fetching a connection from the pool
]);

/** Socket-level codes from pg/Node when the TCP connection cannot be made. */
const SOCKET_CONNECTIVITY_CODES = new Set([
  "ETIMEDOUT",
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "EAI_AGAIN",
]);

/**
 * Connection failures that arrive as a bare Error with no code at all.
 *
 * pg throws "Connection terminated due to connection timeout" as a plain
 * Error when connectionTimeoutMillis fires, so code-based detection alone
 * misses the single most common symptom of an unreachable host.
 */
const CONNECTIVITY_MESSAGE_PATTERNS = [
  /connection terminated/i,
  /timeout exceeded when trying to connect/i,
  /can'?t reach database server/i,
  /connection pool timeout/i,
  /server has closed the connection/i,
  /connection refused/i,
  /socket hang up/i,
  /client has encountered a connection error/i,
];

/**
 * Does this error mean the database could not be reached or answered in time?
 *
 * Checks the cause chain too: the pg adapter often surfaces a socket error
 * wrapped in a Prisma error, and only the inner one carries the real code.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
function isDatabaseUnavailable(error) {
  let current = error;
  for (let depth = 0; current && depth < 5; depth += 1) {
    const code = current.code;
    if (typeof code === "string") {
      if (PRISMA_CONNECTIVITY_CODES.has(code) || SOCKET_CONNECTIVITY_CODES.has(code)) {
        return true;
      }
    }
    // P2010 is "raw query failed" and carries the real reason in meta.
    if (code === "P2010" && current.meta && typeof current.meta.message === "string") {
      if ([...SOCKET_CONNECTIVITY_CODES].some((c) => current.meta.message.includes(c))) {
        return true;
      }
    }
    // Codeless driver errors, matched on their message as a last resort.
    if (typeof current.message === "string") {
      if (CONNECTIVITY_MESSAGE_PATTERNS.some((pattern) => pattern.test(current.message))) {
        return true;
      }
    }
    current = current.cause;
  }
  return false;
}

/**
 * The error a caller should see when the database is down.
 *
 * 503 rather than 500: nothing is wrong with the request, the service simply
 * cannot serve it yet, and the status tells clients and uptime checks that
 * retrying is the right move.
 *
 * @param {Error} originalError
 * @returns {Error & { statusCode: number, isDatabaseOutage: boolean }}
 */
function toServiceUnavailableError(originalError) {
  const error = new Error(
    "The service is temporarily unable to reach its database. Please try again in a moment."
  );
  error.statusCode = 503;
  error.isDatabaseOutage = true;
  error.cause = originalError;
  return error;
}

module.exports = {
  isDatabaseUnavailable,
  toServiceUnavailableError,
  PRISMA_CONNECTIVITY_CODES,
  SOCKET_CONNECTIVITY_CODES,
  CONNECTIVITY_MESSAGE_PATTERNS,
};
