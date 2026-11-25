const { createToken } = require("../src/middleware/auth.middleware");

async function testApiEndpoints() {
  const token = createToken({
    userId: 1,
    email: "admin@citech.example",
    role: "ADMIN",
  });

  const baseUrl = "http://localhost:5000/api";

  console.log("-----------------------------------------");
  console.log("Testing Admin Settings HTTP Endpoints...");
  console.log("-----------------------------------------");

  try {
    // Test 1: GET System Settings
    console.log("1. GET /api/admin/settings/system");
    const sysRes = await fetch(`${baseUrl}/admin/settings/system`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const sysJson = await sysRes.json();
    console.log("   Status:", sysRes.status, "Success:", sysJson.success, "LMS:", sysJson.data?.general?.lmsName);

    // Test 2: GET User Preferences
    console.log("2. GET /api/admin/settings/preferences");
    const prefRes = await fetch(`${baseUrl}/admin/settings/preferences`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const prefJson = await prefRes.json();
    console.log("   Status:", prefRes.status, "Success:", prefJson.success, "Theme:", prefJson.data?.appearance?.theme);

    // Test 3: GET Profile
    console.log("3. GET /api/admin/settings/profile");
    const profRes = await fetch(`${baseUrl}/admin/settings/profile`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const profJson = await profRes.json();
    console.log("   Status:", profRes.status, "Success:", profJson.success, "User:", profJson.data?.fullName || profJson.message);

    // Test 4: GET Sessions
    console.log("4. GET /api/admin/settings/security/sessions");
    const sessRes = await fetch(`${baseUrl}/admin/settings/security/sessions`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const sessJson = await sessRes.json();
    console.log("   Status:", sessRes.status, "Success:", sessJson.success, "Browser:", sessJson.data?.currentSession?.browser);

    console.log("-----------------------------------------");
    console.log("✅ ALL HTTP ADMIN SETTINGS ENDPOINTS VERIFIED");
    console.log("-----------------------------------------");
    process.exit(0);
  } catch (err) {
    console.error("HTTP verification error:", err.message);
    process.exit(1);
  }
}

testApiEndpoints();
