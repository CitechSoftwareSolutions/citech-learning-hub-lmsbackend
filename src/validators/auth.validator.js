const { isValidEmail, isNonEmptyString, isValidJwtFormat } = require("../utils/validation.util");

/**
 * Middleware to validate login request payload
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
function validateLogin(req, res, next) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({
      success: false,
      message: "Request body is required and must be an object",
    });
  }

  const { email, password } = req.body;
  const errors = {};

  // 1. Email validation
  if (email === undefined || email === null || email === "") {
    errors.email = "Email is required";
  } else if (typeof email !== "string" || !isValidEmail(email)) {
    errors.email = "A valid email address is required";
  }

  // 2. Password validation
  if (password === undefined || password === null || password === "") {
    errors.password = "Password is required";
  } else if (typeof password !== "string" || password.trim().length === 0) {
    errors.password = "Password cannot be empty or contain only whitespace";
  }

  if (Object.keys(errors).length > 0) {
    return res.status(400).json({
      success: false,
      message: "Validation failed",
      errors,
    });
  }

  // Sanitize email in request body
  req.body.email = req.body.email.trim().toLowerCase();

  next();
}

/**
 * Middleware to validate token refresh request payload
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
function validateRefreshToken(req, res, next) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({
      success: false,
      message: "Request body is required and must be an object",
    });
  }

  const { refreshToken } = req.body;
  const errors = {};

  if (refreshToken === undefined || refreshToken === null || refreshToken === "") {
    errors.refreshToken = "Refresh token is required";
  } else if (typeof refreshToken !== "string" || !isValidJwtFormat(refreshToken)) {
    errors.refreshToken = "A valid refresh token string is required";
  }

  if (Object.keys(errors).length > 0) {
    return res.status(400).json({
      success: false,
      message: "Validation failed",
      errors,
    });
  }

  req.body.refreshToken = req.body.refreshToken.trim();

  next();
}

module.exports = {
  validateLogin,
  validateRefreshToken,
};
