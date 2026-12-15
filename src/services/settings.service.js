const bcrypt = require("bcryptjs");
const settingsRepository = require("../repositories/settings.repository");
const storageService = require("./storage.service");
const bankTransfer = require("./bankTransfer.service");
const { isValidEmail, normalizeEmail } = require("../utils/validation.util");

/**
 * Get profile of authenticated administrator
 */
async function getProfile(userId) {
  const user = await settingsRepository.getAdminUserById(userId);
  if (!user) {
    const error = new Error("Administrator profile not found");
    error.statusCode = 404;
    throw error;
  }
  return user;
}

/**
 * Update administrator profile personal information
 */
async function updateProfile(userId, { fullName, phone }) {
  const existingUser = await settingsRepository.getAdminUserById(userId);
  if (!existingUser) {
    const error = new Error("Administrator profile not found");
    error.statusCode = 404;
    throw error;
  }

  const updatedUser = await settingsRepository.updateAdminProfile(userId, {
    fullName,
    phone,
  });

  return updatedUser;
}

/**
 * Upload and persist administrator profile photo
 */
async function uploadProfilePhoto(userId, file) {
  if (!file) {
    const error = new Error("No image file provided for upload");
    error.statusCode = 400;
    throw error;
  }

  // Validate MIME type
  const allowedMimeTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  if (!allowedMimeTypes.includes(file.mimetype)) {
    const error = new Error("Invalid file format. Allowed formats: JPG, PNG, WEBP, GIF");
    error.statusCode = 400;
    throw error;
  }

  // Validate size (max 5MB)
  const maxSize = 5 * 1024 * 1024;
  if (file.size > maxSize) {
    const error = new Error("File size exceeds 5MB limit");
    error.statusCode = 400;
    throw error;
  }

  const existingUser = await settingsRepository.getAdminUserById(userId);
  if (!existingUser) {
    const error = new Error("Administrator profile not found");
    error.statusCode = 404;
    throw error;
  }

  let fileUrl;
  try {
    const uploadRes = await storageService.uploadFile({
      buffer: file.buffer,
      originalname: file.originalname || "avatar.png",
      mimetype: file.mimetype,
      folder: "avatars",
    });
    fileUrl = uploadRes.fileUrl;
  } catch (storageErr) {
    console.warn("Storage upload fallback to Data URI:", storageErr.message);
    // Graceful data URI fallback when Cloudflare R2 is offline / mock
    const base64 = file.buffer.toString("base64");
    fileUrl = `data:${file.mimetype};base64,${base64}`;
  }

  // Update user in DB
  const updatedUser = await settingsRepository.updateProfileImage(userId, fileUrl);

  return {
    user: updatedUser,
    profileImage: fileUrl,
  };
}

/**
 * Remove administrator profile photo
 */
async function removeProfilePhoto(userId) {
  const existingUser = await settingsRepository.getAdminUserById(userId);
  if (!existingUser) {
    const error = new Error("Administrator profile not found");
    error.statusCode = 404;
    throw error;
  }

  if (existingUser.profileImage) {
    const key = storageService.extractKeyFromUrl(existingUser.profileImage);
    if (key) {
      await storageService.deleteFile(key);
    }
  }

  const updatedUser = await settingsRepository.updateProfileImage(userId, null);

  return {
    user: updatedUser,
    message: "Profile photo removed successfully",
  };
}

/**
 * Change administrator password securely
 */
async function changePassword(userId, { currentPassword, newPassword }) {
  const user = await settingsRepository.getUserWithPassword(userId);
  if (!user) {
    const error = new Error("User account not found");
    error.statusCode = 404;
    throw error;
  }

  const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!isMatch) {
    const error = new Error("Incorrect current password. Please try again.");
    error.statusCode = 400;
    throw error;
  }

  const isSame = await bcrypt.compare(newPassword, user.passwordHash);
  if (isSame) {
    const error = new Error("New password must be different from current password");
    error.statusCode = 400;
    throw error;
  }

  const newPasswordHash = await bcrypt.hash(newPassword, 12);
  await settingsRepository.updatePassword(userId, newPasswordHash);

  return {
    message: "Password changed successfully. Your account is now secured with the new password.",
  };
}

/**
 * Change administrator email with password verification
 */
async function changeEmail(userId, { newEmail, currentPassword }) {
  const normalizedEmail = normalizeEmail(newEmail);
  if (!isValidEmail(normalizedEmail)) {
    const error = new Error("A valid email address is required");
    error.statusCode = 400;
    throw error;
  }

  const user = await settingsRepository.getUserWithPassword(userId);
  if (!user) {
    const error = new Error("User account not found");
    error.statusCode = 404;
    throw error;
  }

  // Verify current password
  const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!isMatch) {
    const error = new Error("Incorrect password confirmation. Email update canceled.");
    error.statusCode = 400;
    throw error;
  }

  if (user.email.toLowerCase() === normalizedEmail) {
    const error = new Error("The new email is the same as your current email");
    error.statusCode = 400;
    throw error;
  }

  // Check if email already in use
  const existingUserWithEmail = await settingsRepository.findUserByEmail(normalizedEmail);
  if (existingUserWithEmail && existingUserWithEmail.userId !== userId) {
    const error = new Error("This email address is already registered to another user account");
    error.statusCode = 409;
    throw error;
  }

  const updatedUser = await settingsRepository.updateEmail(userId, normalizedEmail);

  return {
    user: updatedUser,
    message: "Email address updated successfully.",
  };
}

/**
 * Get active session information
 */
async function getSessionInfo(req, user) {
  const userAgent = req.headers["user-agent"] || "Unknown Browser / Client";
  const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "127.0.0.1";

  // Parse simple device info
  let device = "Desktop Device";
  if (/mobile/i.test(userAgent)) device = "Mobile Device";
  else if (/tablet|ipad/i.test(userAgent)) device = "Tablet Device";

  let browser = "Web Browser";
  if (/chrome|crios/i.test(userAgent) && !/edge|edg/i.test(userAgent)) browser = "Google Chrome";
  else if (/firefox|fxios/i.test(userAgent)) browser = "Mozilla Firefox";
  else if (/safari/i.test(userAgent) && !/chrome/i.test(userAgent)) browser = "Apple Safari";
  else if (/edg/i.test(userAgent)) browser = "Microsoft Edge";

  let os = "Operating System";
  if (/windows/i.test(userAgent)) os = "Windows";
  else if (/macintosh|mac os x/i.test(userAgent)) os = "macOS";
  else if (/linux/i.test(userAgent)) os = "Linux";
  else if (/android/i.test(userAgent)) os = "Android";
  else if (/iphone|ipad|ipod/i.test(userAgent)) os = "iOS";

  return {
    currentSession: {
      device,
      browser,
      os,
      ip: ip.replace("::ffff:", ""),
      lastActive: new Date().toISOString(),
      isCurrent: true,
      status: "Active",
    },
    sessions: [
      {
        id: "current",
        device: `${browser} on ${os}`,
        ip: ip.replace("::ffff:", ""),
        lastActive: "Just now",
        isCurrent: true,
        location: "Sri Lanka / Colombo",
      },
    ],
  };
}

/**
 * Get administrator user preferences
 */
async function getUserPreferences(userId) {
  return await settingsRepository.getUserPreferences(userId);
}

/**
 * Save administrator user preferences
 */
async function saveUserPreferences(userId, preferences) {
  return await settingsRepository.saveUserPreferences(userId, preferences);
}

/**
 * Get system settings
 */
async function getSystemSettings() {
  return await settingsRepository.getSystemSettings();
}

/**
 * Save system settings
 */
async function saveSystemSettings(settingsUpdate, userId) {
  const update = { ...(settingsUpdate || {}) };
  if (update.payment && typeof update.payment === "object") {
    const payment = { ...update.payment };
    // The single-account fields now come from the first account in the list
    delete payment.bankName;
    delete payment.bankBranch;
    delete payment.bankAccountName;
    delete payment.bankAccountNumber;
    if (payment.bankAccounts !== undefined) Object.assign(payment, bankTransfer.prepareAccounts(payment.bankAccounts));
    update.payment = payment;
  }
  return await settingsRepository.saveSystemSettings(update, userId);
}

/**
 * Upload LMS custom logo
 */
async function uploadLmsLogo(file, userId) {
  if (!file) {
    const error = new Error("No image file provided for logo upload");
    error.statusCode = 400;
    throw error;
  }

  let logoUrl;
  try {
    const uploadRes = await storageService.uploadFile({
      buffer: file.buffer,
      originalname: file.originalname || "lms-logo.png",
      mimetype: file.mimetype,
      folder: "branding",
    });
    logoUrl = uploadRes.fileUrl;
  } catch (storageErr) {
    console.warn("Logo upload fallback to Data URI:", storageErr.message);
    const base64 = file.buffer.toString("base64");
    logoUrl = `data:${file.mimetype};base64,${base64}`;
  }

  // Update in system settings
  const updatedSettings = await settingsRepository.saveSystemSettings(
    {
      branding: { logoUrl },
    },
    userId
  );

  return {
    logoUrl,
    settings: updatedSettings,
  };
}

module.exports = {
  getProfile,
  updateProfile,
  uploadProfilePhoto,
  removeProfilePhoto,
  changePassword,
  changeEmail,
  getSessionInfo,
  getUserPreferences,
  saveUserPreferences,
  getSystemSettings,
  saveSystemSettings,
  uploadLmsLogo,
};
