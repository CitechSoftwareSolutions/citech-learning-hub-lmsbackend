const prisma = require("../config/db");

// In-memory persistent fallback cache for settings and preferences
const systemSettingsCache = new Map();
const userPreferencesCache = new Map();

let isSystemSettingTableAvailable = true;
let isUserPrefTableAvailable = true;

// Initialize default system settings
const DEFAULT_SYSTEM_SETTINGS = {
  general: {
    lmsName: "CITECH LMS",
    organizationName: "CITECH Learning Hub",
    contactEmail: "info@citechlearninghub.com",
    contactPhone: "+94 11 234 5678",
    timezone: "Asia/Colombo (GMT+05:30)",
    dateFormat: "DD/MM/YYYY",
    defaultLanguage: "English (UK)",
  },
  branding: {
    logoUrl: null,
    faviconUrl: null,
    portalTitle: "MedLMS Admin Control Suite",
    loginTagline: "Sign in to view your records and study modules",
    primaryAccent: "#1d4ed8",
    footerText: "© 2026 CITECH LMS. All rights reserved.",
  },
  payment: {
    currencyCode: "LKR",
    currencySymbol: "Rs.",
    installmentReminderDays: 3,
    overdueGraceDays: 7,
    enableOverdueAlerts: true,
    enableReceiptGeneration: true,
    receiptHeader: "CITECH Learning Hub - Official Fee Receipt",
    receiptNotes: "Thank you for your payment. Please retain this receipt for your records.",
    // Bank transfer: shown to everyone paying (website registrations, workshops, LMS installments)
    bankName: "",
    bankBranch: "",
    bankAccountName: "",
    bankAccountNumber: "",
    bankInstructions: "Use your name and the reference shown as the payment reference, then upload a photo or PDF of the slip.",
  },
};

const DEFAULT_USER_PREFERENCES = {
  appearance: {
    theme: "light",
    accentColor: "blue",
    sidebarPreference: "expanded",
    interfaceDensity: "comfortable",
  },
  notifications: {
    studentRegistration: true,
    newEnrollment: true,
    paymentReceived: true,
    paymentOverdue: true,
    upcomingInstallment: true,
    assignmentSubmission: true,
    examSubmission: true,
    systemAnnouncements: true,
    securityAlerts: true,
  },
};

/**
 * Get administrator user by ID
 */
async function getAdminUserById(userId) {
  return await prisma.user.findUnique({
    where: { userId },
    select: {
      userId: true,
      fullName: true,
      email: true,
      phone: true,
      role: true,
      profileImage: true,
      status: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

/**
 * Get full user by ID including password hash
 */
async function getUserWithPassword(userId) {
  return await prisma.user.findUnique({
    where: { userId },
  });
}

/**
 * Find user by email (for uniqueness check)
 */
async function findUserByEmail(email) {
  return await prisma.user.findUnique({
    where: { email },
  });
}

/**
 * Update administrator profile info
 */
async function updateAdminProfile(userId, { fullName, phone }) {
  const data = {};
  if (fullName !== undefined) data.fullName = fullName.trim();
  if (phone !== undefined) data.phone = phone ? phone.trim() : null;

  return await prisma.user.update({
    where: { userId },
    data,
    select: {
      userId: true,
      fullName: true,
      email: true,
      phone: true,
      role: true,
      profileImage: true,
      status: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

/**
 * Update user's profile image
 */
async function updateProfileImage(userId, profileImageUrl) {
  return await prisma.user.update({
    where: { userId },
    data: {
      profileImage: profileImageUrl,
    },
    select: {
      userId: true,
      fullName: true,
      email: true,
      phone: true,
      role: true,
      profileImage: true,
      status: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

/**
 * Update password hash
 */
async function updatePassword(userId, passwordHash) {
  return await prisma.user.update({
    where: { userId },
    data: { passwordHash },
  });
}

/**
 * Update user email
 */
async function updateEmail(userId, newEmail) {
  return await prisma.user.update({
    where: { userId },
    data: { email: newEmail.toLowerCase().trim() },
    select: {
      userId: true,
      fullName: true,
      email: true,
      phone: true,
      role: true,
      profileImage: true,
      status: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

/**
 * Get User Preferences (with graceful DB and memory fallback)
 */
async function getUserPreferences(userId) {
  if (isUserPrefTableAvailable) {
    try {
      if (prisma.userPreference) {
        const record = await prisma.userPreference.findUnique({
          where: { userId },
        });
        if (record && record.preferences) {
          return {
            ...DEFAULT_USER_PREFERENCES,
            ...(typeof record.preferences === "object" ? record.preferences : JSON.parse(record.preferences)),
          };
        }
      }
    } catch (err) {
      if (err.message && err.message.includes("does not exist")) {
        isUserPrefTableAvailable = false;
      }
      console.warn("UserPreference DB query fallback:", err.message);
    }
  }

  // Fallback to cache
  if (userPreferencesCache.has(userId)) {
    return userPreferencesCache.get(userId);
  }

  return DEFAULT_USER_PREFERENCES;
}

/**
 * Save User Preferences
 */
async function saveUserPreferences(userId, preferences) {
  const existing = await getUserPreferences(userId);
  const merged = {
    ...DEFAULT_USER_PREFERENCES,
    ...existing,
    ...preferences,
    appearance: {
      ...DEFAULT_USER_PREFERENCES.appearance,
      ...(existing.appearance || {}),
      ...(preferences.appearance || {}),
    },
    notifications: {
      ...DEFAULT_USER_PREFERENCES.notifications,
      ...(existing.notifications || {}),
      ...(preferences.notifications || {}),
    },
  };

  if (isUserPrefTableAvailable) {
    try {
      if (prisma.userPreference) {
        await prisma.userPreference.upsert({
          where: { userId },
          create: {
            userId,
            preferences: merged,
          },
          update: {
            preferences: merged,
          },
        });
      }
    } catch (err) {
      if (err.message && err.message.includes("does not exist")) {
        isUserPrefTableAvailable = false;
      }
      console.warn("UserPreference DB upsert fallback:", err.message);
    }
  }

  userPreferencesCache.set(userId, merged);
  return merged;
}

/**
 * Get System Settings
 */
async function getSystemSettings() {
  if (isSystemSettingTableAvailable) {
    try {
      if (prisma.systemSetting) {
        const rows = await prisma.systemSetting.findMany();
        if (rows && rows.length > 0) {
          const result = JSON.parse(JSON.stringify(DEFAULT_SYSTEM_SETTINGS));
          for (const row of rows) {
            if (row.settingKey && row.settingValue) {
              result[row.settingKey] = typeof row.settingValue === "object"
                ? row.settingValue
                : JSON.parse(row.settingValue);
            }
          }
          return result;
        }
      }
    } catch (err) {
      if (err.message && err.message.includes("does not exist")) {
        isSystemSettingTableAvailable = false;
      }
      console.warn("SystemSetting DB query fallback:", err.message);
    }
  }

  // Memory cache fallback
  if (systemSettingsCache.has("global_settings")) {
    return systemSettingsCache.get("global_settings");
  }

  return DEFAULT_SYSTEM_SETTINGS;
}

/**
 * Save System Settings (Admin only)
 */
async function saveSystemSettings(settingsUpdate, updatedByUserId) {
  const current = await getSystemSettings();
  const updated = {
    general: { ...current.general, ...(settingsUpdate.general || {}) },
    branding: { ...current.branding, ...(settingsUpdate.branding || {}) },
    payment: { ...current.payment, ...(settingsUpdate.payment || {}) },
  };

  if (isSystemSettingTableAvailable) {
    try {
      if (prisma.systemSetting) {
        for (const [key, value] of Object.entries(updated)) {
          await prisma.systemSetting.upsert({
            where: { settingKey: key },
            create: {
              settingKey: key,
              settingValue: value,
              category: key.toUpperCase(),
              updatedBy: updatedByUserId,
            },
            update: {
              settingValue: value,
              category: key.toUpperCase(),
              updatedBy: updatedByUserId,
            },
          });
        }
      }
    } catch (err) {
      if (err.message && err.message.includes("does not exist")) {
        isSystemSettingTableAvailable = false;
      }
      console.warn("SystemSetting DB upsert fallback:", err.message);
    }
  }

  systemSettingsCache.set("global_settings", updated);
  return updated;
}

module.exports = {
  getAdminUserById,
  getUserWithPassword,
  findUserByEmail,
  updateAdminProfile,
  updateProfileImage,
  updatePassword,
  updateEmail,
  getUserPreferences,
  saveUserPreferences,
  getSystemSettings,
  saveSystemSettings,
  DEFAULT_SYSTEM_SETTINGS,
  DEFAULT_USER_PREFERENCES,
};
