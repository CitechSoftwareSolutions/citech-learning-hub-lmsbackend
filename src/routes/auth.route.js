const express = require("express");
const authController = require("../controllers/auth.controller");
const settingsController = require("../controllers/settings.controller");
const { authenticateToken, optionalAuthenticateToken } = require("../middleware/auth.middleware");
const { validateLogin, validateRefreshToken } = require("../validators/auth.validator");

const router = express.Router();

// GET /api/auth/branding - Public / Student LMS branding details (Logo, Title, Tagline)
router.get("/branding", settingsController.getPublicBranding);

// POST /api/auth/login - Public user authentication with field validation
router.post("/login", validateLogin, authController.login);

// POST /api/auth/refresh - Refresh access token with token format validation
router.post("/refresh", validateRefreshToken, authController.refreshToken);

// POST /api/auth/logout - Public / Authenticated logout session termination
router.post("/logout", optionalAuthenticateToken, authController.logout);

// GET /api/auth/session-check - Verify if token session is currently the active session
router.get("/session-check", authenticateToken, authController.checkSession);

// POST /api/auth/first-time-password - Student first-time password reset & login
router.post("/first-time-password", authController.firstTimePasswordReset);

// POST /api/auth/forgot-password - Request password reset OTP by email
router.post("/forgot-password", authController.forgotPassword);

// POST /api/auth/verify-otp - Verify 6-digit OTP code and get reset session token
router.post("/verify-otp", authController.verifyOtp);

// POST /api/auth/reset-password - Reset password using verified token
router.post("/reset-password", authController.resetPassword);

// GET /api/auth/me - Get current logged-in user profile
router.get("/me", authenticateToken, authController.getMe);

module.exports = router;


