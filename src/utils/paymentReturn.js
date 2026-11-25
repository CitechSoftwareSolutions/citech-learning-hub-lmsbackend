const { PAYMENT_RETURN_ORIGINS, FRONTEND_URL, NODE_ENV } = require("../config/env");
const { BadRequestError } = require("./errors");

/**
 * Where the payment gateway may send a candidate back to after checkout.
 * Only the configured sites (the public website and the LMS) are accepted, so a
 * checkout can never be used to redirect someone to an arbitrary address.
 */
function allowedReturnOrigins() {
  const origins = new Set(PAYMENT_RETURN_ORIGINS);
  if (NODE_ENV !== "production") {
    origins.add(new URL(FRONTEND_URL).origin);
    origins.add("http://localhost:3000");
    origins.add("http://localhost:3001");
  }
  return origins;
}

/**
 * Validate a browser-supplied return URL and add our own query parameters to it.
 * @param {unknown} value
 * @param {Record<string, string>} params - e.g. { ref: booking.reference }
 * @returns {URL}
 */
function parseReturnUrl(value, params = {}) {
  let url;
  try {
    url = new URL(String(value || ""));
  } catch {
    throw new BadRequestError("A valid returnUrl is required");
  }
  if (!allowedReturnOrigins().has(url.origin)) {
    throw new BadRequestError("returnUrl is not an allowed site");
  }
  for (const [key, val] of Object.entries(params)) url.searchParams.set(key, val);
  return url;
}

module.exports = { allowedReturnOrigins, parseReturnUrl };
