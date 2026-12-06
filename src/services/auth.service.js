const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const authRepository = require("../repositories/auth.repository");
const emailService = require("./email.service");
const { JWT_ACCESS_SECRET, FRONTEND_URL } = require("../config/env");
const { generateTokenPair, verifyRefreshToken } = require("../middleware/auth.middleware");
const { isValidEmail, normalizeEmail, isNonEmptyString, isValidJwtFormat } = require("../utils/validation.util");

// In-memory tracker of each account's current session, keyed by user id. One session per
// ACCOUNT at a time (the database's currentSessionId is the source of truth). It used to be
// keyed by role, which allowed only one signed-in student in the whole system: every new
// student login signed the previous student out.
const activeRoleSessions = new Map();

/**
 * Authenticate user credentials and issue tokens
 * @param {object} inputData
 * @returns {Promise<object>}
 */
async function login(inputData) {
  if (!inputData || typeof inputData !== "object") {
    const error = new Error("Request body is required");
    error.statusCode = 400;
    throw error;
  }

  const { email, password } = inputData;

  // 1. Validate email
  if (!isValidEmail(email)) {
    const error = new Error("A valid email address is required");
    error.statusCode = 400;
    throw error;
  }
  const normalizedEmail = normalizeEmail(email);

  // 2. Validate password
  if (!isNonEmptyString(password)) {
    const error = new Error("Password is required and cannot be empty");
    error.statusCode = 400;
    throw error;
  }

  // 3. Find user
  const user = await authRepository.findUserByEmailWithProfile(normalizedEmail);
  if (!user) {
    const error = new Error("Invalid email or password");
    error.statusCode = 401;
    throw error;
  }

  // 4. Verify password
  const isMatch = await bcrypt.compare(password, user.passwordHash);
  if (!isMatch) {
    const error = new Error("Invalid email or password");
    error.statusCode = 401;
    throw error;
  }

  // 5. Check account status
  if (user.status === "INACTIVE") {
    const error = new Error("Your access to the LMS portal has been suspended by an administrator. Please contact support.");
    error.statusCode = 403;
    throw error;
  }

  if (user.status === "PENDING") {
    const error = new Error("Your account is pending verification.");
    error.statusCode = 403;
    throw error;
  }

  // 6. Generate a new unique sessionId and persist to DB (invalidates any older session for this user)
  const newSessionId = crypto.randomUUID();
  await authRepository.updateUserActiveSession(user.userId, newSessionId);

  // Remember this account's single active session
  activeRoleSessions.set(user.userId, {
    userId: user.userId,
    sessionId: newSessionId,
    loggedInAt: Date.now(),
  });

  // 7. Generate tokens embedding the active sessionId
  const { accessToken, refreshToken } = generateTokenPair(user, newSessionId);

  return {
    user: {
      userId: user.userId,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      role: user.role,
      status: user.status,
      profileImage: user.profileImage,
      student: user.student || null,
      instructor: user.instructor || null,
    },
    accessToken,
    refreshToken,
    sessionId: newSessionId,
  };
}

/**
 * Refresh access and refresh tokens
 * @param {object} inputData
 * @returns {Promise<object>}
 */
async function refreshToken(inputData) {
  if (!inputData || typeof inputData !== "object" || !inputData.refreshToken) {
    const error = new Error("Refresh token is required");
    error.statusCode = 400;
    throw error;
  }

  const tokenString = String(inputData.refreshToken).trim();
  const decoded = verifyRefreshToken(tokenString);

  if (!decoded || !decoded.userId) {
    const error = new Error("Invalid or expired refresh token");
    error.statusCode = 401;
    throw error;
  }

  const user = await authRepository.findUserByIdWithProfile(decoded.userId);
  if (!user) {
    const error = new Error("User associated with this token not found");
    error.statusCode = 401;
    throw error;
  }

  if (user.status === "INACTIVE") {
    const error = new Error("Your access to the LMS portal has been suspended by an administrator. Please contact support.");
    error.statusCode = 403;
    throw error;
  }

  if (user.status === "PENDING") {
    const error = new Error("Your account is pending verification.");
    error.statusCode = 403;
    throw error;
  }

  // Verify that this refresh token's sessionId matches the current active session in DB (if set)
  if (decoded.sessionId && user.currentSessionId && decoded.sessionId !== user.currentSessionId) {
    const error = new Error("Session has been terminated because this account was logged in from another browser or window.");
    error.statusCode = 401;
    throw error;
  }

  // Single session per account across browsers/tabs
  const roleSession = activeRoleSessions.get(user.userId);
  if (roleSession && (roleSession.userId !== user.userId || (decoded.sessionId && roleSession.sessionId !== decoded.sessionId))) {
    const error = new Error("Session has been terminated because this account was logged in from another browser or window.");
    error.statusCode = 401;
    throw error;
  }

  const activeSessionId = user.currentSessionId || decoded.sessionId || crypto.randomUUID();
  const tokens = generateTokenPair(user, activeSessionId);

  return {
    user: {
      userId: user.userId,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      role: user.role,
      status: user.status,
      profileImage: user.profileImage,
      student: user.student || null,
      instructor: user.instructor || null,
    },
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    sessionId: activeSessionId,
  };
}

/**
 * Get current authenticated user details
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function getMe(requestingUser) {
  if (!requestingUser || !requestingUser.userId) {
    const error = new Error("Authentication required");
    error.statusCode = 401;
    throw error;
  }

  const user = await authRepository.findUserByIdWithProfile(requestingUser.userId);
  if (!user) {
    const error = new Error("User not found");
    error.statusCode = 404;
    throw error;
  }

  return user;
}

/**
 * Logout handler (acknowledges session termination and clears DB session if matched)
 * @param {object} [requestingUser]
 * @returns {Promise<object>}
 */
async function logout(requestingUser) {
  if (requestingUser && requestingUser.userId) {
    try {
      const activeSession = await authRepository.getUserActiveSession(requestingUser.userId);
      if (!requestingUser.sessionId || activeSession === requestingUser.sessionId) {
        await authRepository.updateUserActiveSession(requestingUser.userId, null);
      }
      if (requestingUser.role) {
        const roleSession = activeRoleSessions.get(requestingUser.userId);
        if (roleSession && roleSession.sessionId === requestingUser.sessionId) {
          activeRoleSessions.delete(requestingUser.userId);
        }
      }
    } catch {
      // Continue without breaking logout
    }
  }
  return { message: "Logged out successfully" };
}

/**
 * Check if current token session matches the active session in DB
 * @param {object} requestingUser
 * @returns {Promise<object>}
 */
async function checkSession(requestingUser) {
  if (!requestingUser || !requestingUser.userId) {
    return { active: false, reason: "unauthenticated" };
  }
  const activeSession = await authRepository.getUserActiveSession(requestingUser.userId);
  if (activeSession && requestingUser.sessionId && requestingUser.sessionId !== activeSession) {
    return { active: false, reason: "concurrent_session" };
  }

  // Single session per account across browsers/tabs
  if (requestingUser.role) {
    const roleSession = activeRoleSessions.get(requestingUser.userId);
    if (roleSession) {
      if (
        roleSession.userId !== requestingUser.userId ||
        (requestingUser.sessionId && roleSession.sessionId !== requestingUser.sessionId)
      ) {
        return { active: false, reason: "concurrent_session" };
      }
    }
  }

  return { active: true };
}

/**
 * Set new password on first login & issue authenticated tokens
 * @param {object} inputData
 * @param {string} inputData.email
 * @param {string} inputData.currentPassword
 * @param {string} inputData.newPassword
 * @returns {Promise<object>}
 */
async function firstTimePasswordReset(inputData) {
  if (!inputData || typeof inputData !== "object") {
    const error = new Error("Request body is required");
    error.statusCode = 400;
    throw error;
  }

  const { email, currentPassword, newPassword } = inputData;

  if (!isValidEmail(email)) {
    const error = new Error("A valid email address is required");
    error.statusCode = 400;
    throw error;
  }
  const normalizedEmail = normalizeEmail(email);

  if (!isNonEmptyString(currentPassword)) {
    const error = new Error("Current temporary password is required");
    error.statusCode = 400;
    throw error;
  }

  if (!isNonEmptyString(newPassword) || newPassword.length < 8) {
    const error = new Error("New password must be at least 8 characters long");
    error.statusCode = 400;
    throw error;
  }

  const user = await authRepository.findUserByEmailWithProfile(normalizedEmail);
  if (!user) {
    const error = new Error("Invalid credentials or user not found");
    error.statusCode = 401;
    throw error;
  }

  const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!isMatch) {
    const error = new Error("Invalid current password");
    error.statusCode = 401;
    throw error;
  }

  if (user.status === "INACTIVE") {
    const error = new Error("Your access to the LMS portal has been suspended by an administrator. Please contact support.");
    error.statusCode = 403;
    throw error;
  }

  // Hash new password and update
  const newPasswordHash = await bcrypt.hash(newPassword, 12);
  await authRepository.updateUserPassword(user.userId, newPasswordHash);

  // Generate unique session id
  const activeSessionId = crypto.randomUUID();
  await authRepository.updateUserActiveSession(user.userId, activeSessionId);

  // Remember this account's single active session
  activeRoleSessions.set(user.userId, {
    userId: user.userId,
    sessionId: activeSessionId,
    loggedInAt: Date.now(),
  });

  // Issue authenticated tokens with sessionId embedded
  const { accessToken, refreshToken } = generateTokenPair(user, activeSessionId);

  return {
    user: {
      userId: user.userId,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      role: user.role,
      status: user.status,
      profileImage: user.profileImage,
      student: user.student,
      instructor: user.instructor,
    },
    accessToken,
    refreshToken,
    sessionId: activeSessionId,
  };
}

// In-memory OTP storage: email -> { otp, expiresAt, attempts, createdAt, userId }
const otpStore = new Map();

// Periodic cleanup of expired OTPs every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [email, entry] of otpStore.entries()) {
    if (entry.expiresAt <= now) {
      otpStore.delete(email);
    }
  }
}, 5 * 60 * 1000).unref();

/**
 * Request password reset with 6-digit OTP email
 * @param {string} email
 * @returns {Promise<{ message: string }>}
 */
async function requestPasswordReset(email) {
  if (!isValidEmail(email)) {
    const error = new Error("A valid email address is required");
    error.statusCode = 400;
    throw error;
  }

  const normalizedEmail = normalizeEmail(email);
  const user = await authRepository.findUserByEmailWithProfile(normalizedEmail);

  // Generate 6-digit numeric OTP
  const generatedOtp = Math.floor(100000 + Math.random() * 900000).toString();

  // Save OTP with 10-minute expiry
  otpStore.set(normalizedEmail, {
    otp: generatedOtp,
    expiresAt: Date.now() + 10 * 60 * 1000,
    attempts: 0,
    createdAt: Date.now(),
    userId: user ? user.userId : null,
  });

  if (user) {
    // Send email with 6-digit OTP
    await emailService.sendPasswordResetOtpEmail({
      to: user.email,
      fullName: user.fullName,
      otpCode: generatedOtp,
      expiresInMins: 10,
    });
  }

  return {
    message: "A 6-digit verification code has been sent to your email address.",
  };
}

/**
 * Verify 6-digit OTP code and return single-use resetToken
 * @param {object} inputData
 * @param {string} inputData.email
 * @param {string} inputData.otp
 * @returns {Promise<{ message: string, resetToken: string }>}
 */
async function verifyPasswordResetOtp(inputData) {
  if (!inputData || typeof inputData !== "object") {
    const error = new Error("Request body is required");
    error.statusCode = 400;
    throw error;
  }

  const { email, otp } = inputData;

  if (!isValidEmail(email)) {
    const error = new Error("A valid email address is required");
    error.statusCode = 400;
    throw error;
  }

  if (!isNonEmptyString(otp) || otp.trim().length !== 6) {
    const error = new Error("Please enter a valid 6-digit verification code");
    error.statusCode = 400;
    throw error;
  }

  const normalizedEmail = normalizeEmail(email);
  const entry = otpStore.get(normalizedEmail);

  if (!entry || entry.expiresAt <= Date.now()) {
    const error = new Error("Verification code has expired or is invalid. Please request a new code.");
    error.statusCode = 400;
    throw error;
  }

  if (entry.attempts >= 5) {
    otpStore.delete(normalizedEmail);
    const error = new Error("Too many failed attempts. Please request a new verification code.");
    error.statusCode = 400;
    throw error;
  }

  if (entry.otp !== otp.trim()) {
    entry.attempts++;
    const remaining = 5 - entry.attempts;
    const error = new Error(`Incorrect verification code. ${remaining > 0 ? `${remaining} attempts remaining.` : ""}`);
    error.statusCode = 400;
    throw error;
  }

  // OTP is valid - consume it
  otpStore.delete(normalizedEmail);

  // Generate a temporary 15-minute reset token
  const resetToken = jwt.sign(
    {
      userId: entry.userId,
      email: normalizedEmail,
      purpose: "otp_verified_reset",
    },
    JWT_ACCESS_SECRET,
    { expiresIn: "15m" }
  );

  return {
    message: "Verification code confirmed successfully.",
    resetToken,
  };
}

/**
 * Reset password using verification token
 * @param {object} inputData
 * @param {string} inputData.token
 * @param {string} inputData.newPassword
 * @returns {Promise<{ message: string }>}
 */
async function resetPassword(inputData) {
  if (!inputData || typeof inputData !== "object") {
    const error = new Error("Request body is required");
    error.statusCode = 400;
    throw error;
  }

  const { token, newPassword } = inputData;

  if (!isNonEmptyString(token)) {
    const error = new Error("Reset token is required");
    error.statusCode = 400;
    throw error;
  }

  if (!isNonEmptyString(newPassword) || newPassword.length < 8) {
    const error = new Error("New password must be at least 8 characters long");
    error.statusCode = 400;
    throw error;
  }

  let decoded;
  try {
    decoded = jwt.verify(token, JWT_ACCESS_SECRET);
  } catch (err) {
    const error = new Error("The reset session has expired or is invalid. Please start over.");
    error.statusCode = 400;
    throw error;
  }

  if (!decoded || (decoded.purpose !== "otp_verified_reset" && decoded.purpose !== "password_reset") || !decoded.userId) {
    const error = new Error("Invalid reset session payload");
    error.statusCode = 400;
    throw error;
  }

  const user = await authRepository.findUserByIdWithProfile(decoded.userId);
  if (!user) {
    const error = new Error("Account not found");
    error.statusCode = 404;
    throw error;
  }

  // Hash new password and update user in database
  const newPasswordHash = await bcrypt.hash(newPassword, 12);
  await authRepository.updateUserPassword(user.userId, newPasswordHash);

  return {
    message: "Your password has been successfully updated. You may now sign in with your new password.",
  };
}

module.exports = {
  login,
  refreshToken,
  getMe,
  logout,
  checkSession,
  firstTimePasswordReset,
  requestPasswordReset,
  verifyPasswordResetOtp,
  resetPassword,
};

