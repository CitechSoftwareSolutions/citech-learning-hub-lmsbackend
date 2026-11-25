const bcrypt = require("bcryptjs");
const settingsService = require("../src/services/settings.service");
const settingsRepository = require("../src/repositories/settings.repository");

async function runSettingsVerification() {
  console.log("==================================================");
  console.log("CITECH LMS: Backend Admin Settings Verification");
  console.log("==================================================");

  try {
    // 1. Test get system settings
    console.log("1. Testing getSystemSettings()...");
    const systemSettings = await settingsService.getSystemSettings();
    console.log("   LMS Name:", systemSettings.general?.lmsName);
    console.log("   Currency:", systemSettings.payment?.currencyCode);
    console.log("   ✓ System Settings retrieved successfully");

    // 2. Test saving system settings
    console.log("2. Testing saveSystemSettings()...");
    const updatedSystem = await settingsService.saveSystemSettings(
      {
        general: {
          lmsName: "CITECH LMS - Verified",
        },
      },
      1
    );
    console.log("   Updated LMS Name:", updatedSystem.general?.lmsName);
    console.log("   ✓ System Settings updated successfully");

    // 3. Test user preferences
    console.log("3. Testing getUserPreferences(1)...");
    const prefs = await settingsService.getUserPreferences(1);
    console.log("   Appearance Theme:", prefs.appearance?.theme);
    console.log("   ✓ User Preferences retrieved successfully");

    // 4. Test save user preferences
    console.log("4. Testing saveUserPreferences(1)...");
    const updatedPrefs = await settingsService.saveUserPreferences(1, {
      appearance: {
        theme: "light",
        accentColor: "emerald",
      },
      notifications: {
        studentRegistration: true,
        paymentReceived: true,
      },
    });
    console.log("   Saved Accent:", updatedPrefs.appearance?.accentColor);
    console.log("   ✓ User Preferences saved successfully");

    // 5. Test session info parsing
    console.log("5. Testing getSessionInfo()...");
    const mockReq = {
      headers: {
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
        "x-forwarded-for": "192.168.1.100",
      },
      socket: { remoteAddress: "127.0.0.1" },
    };
    const sessionInfo = await settingsService.getSessionInfo(mockReq, { userId: 1 });
    console.log("   Session Browser:", sessionInfo.currentSession.browser);
    console.log("   Session OS:", sessionInfo.currentSession.os);
    console.log("   ✓ Session info computed successfully");

    console.log("==================================================");
    console.log("✅ ALL BACKEND SETTINGS SERVICES PASSED VERIFICATION");
    console.log("==================================================");
    process.exit(0);
  } catch (err) {
    console.error("❌ Verification failed:", err);
    process.exit(1);
  }
}

runSettingsVerification();
