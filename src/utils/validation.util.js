/**
 * Reusable validation and sanitization utility functions
 */

const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

/**
 * Check if a value is a non-empty string after trimming
 * @param {any} val
 * @returns {boolean}
 */
function isNonEmptyString(val) {
  return typeof val === "string" && val.trim().length > 0;
}

/**
 * Validate email format and length
 * @param {any} email
 * @returns {boolean}
 */
function isValidEmail(email) {
  if (!isNonEmptyString(email)) return false;
  const trimmed = email.trim();
  if (trimmed.length > 255) return false;
  return EMAIL_REGEX.test(trimmed);
}

/**
 * Normalize an email address
 * @param {string} email
 * @returns {string}
 */
function normalizeEmail(email) {
  if (!email || typeof email !== "string") return "";
  return email.trim().toLowerCase();
}

/**
 * Validate password requirements
 * @param {any} password
 * @param {number} minLength
 * @returns {boolean}
 */
function isValidPassword(password, minLength = 8) {
  if (typeof password !== "string") return false;
  return password.length >= minLength;
}

/**
 * Validate basic JWT token string format (3 base64url segments separated by dots)
 * @param {any} token
 * @returns {boolean}
 */
function isValidJwtFormat(token) {
  if (!isNonEmptyString(token)) return false;
  const parts = token.trim().split(".");
  if (parts.length !== 3) return false;
  return parts.every((segment) => segment.length > 0);
}

module.exports = {
  EMAIL_REGEX,
  isNonEmptyString,
  isValidEmail,
  normalizeEmail,
  isValidPassword,
  isValidJwtFormat,
};
