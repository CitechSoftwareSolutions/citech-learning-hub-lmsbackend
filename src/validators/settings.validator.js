const { isValidEmail, normalizeEmail, isNonEmptyString } = require("../utils/validation.util");

/**
 * Validate Profile Update Request
 */
function validateProfileUpdate(req, res, next) {
  const { fullName, phone } = req.body || {};
  const errors = {};

  if (fullName !== undefined) {
    if (!isNonEmptyString(fullName) || fullName.trim().length < 2) {
      errors.fullName = "Full name must be at least 2 characters long";
    }
  }

  if (phone !== undefined && phone !== null && phone !== "") {
    const phoneRegex = /^[+]?[(]?[0-9]{1,4}[)]?[-\s./0-9]{6,15}$/;
    if (!phoneRegex.test(String(phone).trim())) {
      errors.phone = "Please enter a valid phone number format";
    }
  }

  if (Object.keys(errors).length > 0) {
    return res.status(400).json({
      success: false,
      message: "Validation failed",
      errors,
    });
  }

  next();
}

/**
 * Validate Password Change Request
 */
function validatePasswordChange(req, res, next) {
  const { currentPassword, newPassword, confirmPassword } = req.body || {};
  const errors = {};

  if (!isNonEmptyString(currentPassword)) {
    errors.currentPassword = "Current password is required";
  }

  if (!isNonEmptyString(newPassword) || newPassword.length < 8) {
    errors.newPassword = "New password must be at least 8 characters long";
  } else if (!/(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])/.test(newPassword)) {
    errors.newPassword = "Password must contain at least one uppercase letter, one lowercase letter, and one number";
  }

  if (confirmPassword === undefined || confirmPassword === null) {
    errors.confirmPassword = "Confirmation password is required";
  } else if (newPassword !== confirmPassword) {
    errors.confirmPassword = "New passwords do not match";
  }

  if (currentPassword && newPassword && currentPassword === newPassword) {
    errors.newPassword = "New password must be different from current password";
  }

  if (Object.keys(errors).length > 0) {
    return res.status(400).json({
      success: false,
      message: "Validation failed",
      errors,
    });
  }

  next();
}

/**
 * Validate Email Change Request
 */
function validateEmailChange(req, res, next) {
  const { newEmail, currentPassword } = req.body || {};
  const errors = {};

  if (!isValidEmail(newEmail)) {
    errors.newEmail = "A valid email address is required";
  }

  if (!isNonEmptyString(currentPassword)) {
    errors.currentPassword = "Current password is required for email changes";
  }

  if (Object.keys(errors).length > 0) {
    return res.status(400).json({
      success: false,
      message: "Validation failed",
      errors,
    });
  }

  next();
}

module.exports = {
  validateProfileUpdate,
  validatePasswordChange,
  validateEmailChange,
};
