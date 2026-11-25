const crypto = require("crypto");
const { WEBSITE_API_KEY } = require("../config/env");

/**
 * Only the public website's server may call these routes: it sends the shared
 * secret WEBSITE_API_KEY in the x-website-api-key header. Browsers never see it.
 * With no key configured the routes are switched off.
 */
function requireWebsiteKey(req, res, next) {
  if (!WEBSITE_API_KEY) {
    return res.status(503).json({ success: false, message: "Website access is not configured on the server" });
  }
  const sent = Buffer.from(String(req.get("x-website-api-key") || ""));
  const expected = Buffer.from(WEBSITE_API_KEY);
  if (sent.length !== expected.length || !crypto.timingSafeEqual(sent, expected)) {
    return res.status(401).json({ success: false, message: "Invalid website key" });
  }
  next();
}

module.exports = { requireWebsiteKey };
