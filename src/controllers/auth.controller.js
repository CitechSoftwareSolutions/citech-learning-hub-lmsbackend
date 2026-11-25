const authService = require("../services/auth.service");

/**
 * Controller to handle user login
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function login(req, res, next) {
  try {
    const data = await authService.login(req.body);

    return res.status(200).json({
      success: true,
      message: "Login successful",
      data,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error during login:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error during login",
    });
  }
}

/**
 * Controller to handle refresh token requests
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function refreshToken(req, res, next) {
  try {
    const data = await authService.refreshToken(req.body);

    return res.status(200).json({
      success: true,
      message: "Token refreshed successfully",
      data,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error during token refresh:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error during token refresh",
    });
  }
}

/**
 * Controller to handle getting current authenticated user details
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function getMe(req, res, next) {
  try {
    const user = await authService.getMe(req.user);

    return res.status(200).json({
      success: true,
      message: "User details fetched successfully",
      data: user,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error fetching user details:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while fetching user details",
    });
  }
}

/**
 * Controller to handle user logout
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function logout(req, res, next) {
  try {
    const result = await authService.logout(req.user);

    return res.status(200).json({
      success: true,
      message: result.message,
    });
  } catch (error) {
    console.error("Error during logout:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error during logout",
    });
  }
}

/**
 * Controller to verify if user's current session token is still active
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function checkSession(req, res, next) {
  try {
    const result = await authService.checkSession(req.user);
    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    console.error("Error during session check:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error during session check",
    });
  }
}

/**
 * Controller to handle first-time student password change & login
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function firstTimePasswordReset(req, res, next) {
  try {
    const data = await authService.firstTimePasswordReset(req.body);

    return res.status(200).json({
      success: true,
      message: "Password updated successfully. Welcome!",
      data,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error during first-time password reset:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error during password reset",
    });
  }
}

/**
 * Controller to handle forgot password request
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function forgotPassword(req, res, next) {
  try {
    const { email } = req.body || {};
    const result = await authService.requestPasswordReset(email);

    return res.status(200).json({
      success: true,
      message: result.message,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error during forgot password request:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error during password reset request",
    });
  }
}

/**
 * Controller to verify 6-digit OTP
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function verifyOtp(req, res, next) {
  try {
    const data = await authService.verifyPasswordResetOtp(req.body);

    return res.status(200).json({
      success: true,
      message: data.message,
      resetToken: data.resetToken,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error during OTP verification:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error during OTP verification",
    });
  }
}

/**
 * Controller to handle password reset submission
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function resetPassword(req, res, next) {
  try {
    const result = await authService.resetPassword(req.body);

    return res.status(200).json({
      success: true,
      message: result.message,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error during password reset:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error during password reset",
    });
  }
}

module.exports = {
  login,
  refreshToken,
  getMe,
  logout,
  checkSession,
  firstTimePasswordReset,
  forgotPassword,
  verifyOtp,
  resetPassword,
};
