const { MPGS } = require("../config/env");
const { ServiceUnavailableError, BadGatewayError } = require("../utils/errors");

/**
 * Commercial Bank MPGS (Mastercard Payment Gateway Services) hosted checkout.
 *
 * Same merchant and flow as the institute website: the server starts a checkout
 * session, the browser shows the gateway's payment page, and once the candidate
 * returns the server asks the gateway for the order's status. Payment is never
 * trusted from the browser.
 */

/** Order statuses that mean the money has been taken */
const PAID_STATUSES = new Set(["CAPTURED", "AUTHORIZED"]);
/** Order statuses that mean the attempt is over and nothing was taken */
const FAILED_STATUSES = new Set(["FAILED", "CANCELLED", "DECLINED"]);

function isConfigured() {
  return Boolean(MPGS.MERCHANT_ID && MPGS.API_PASSWORD && MPGS.GATEWAY_URL);
}

function assertConfigured() {
  if (!isConfigured()) {
    throw new ServiceUnavailableError("Online payment is not configured on the server");
  }
}

function merchantUrl(path) {
  return `${MPGS.GATEWAY_URL}/api/rest/version/${MPGS.API_VERSION}/merchant/${MPGS.MERCHANT_ID}${path}`;
}

function authHeader() {
  const token = Buffer.from(`merchant.${MPGS.MERCHANT_ID}:${MPGS.API_PASSWORD}`).toString("base64");
  return `Basic ${token}`;
}

/** URL of the gateway's checkout.js, which the browser loads to show the payment page */
function checkoutScriptUrl() {
  return `${MPGS.GATEWAY_URL}/static/checkout/checkout.min.js`;
}

/**
 * Start a hosted checkout session for one order.
 * @param {object} params
 * @param {string} params.orderId - Unique per attempt
 * @param {number} params.amount
 * @param {string} params.currency
 * @param {string} params.description
 * @param {string} params.reference - Our own reference, shown in the merchant portal
 * @param {string} params.returnUrl - Where the gateway sends the candidate afterwards
 * @param {string} params.merchantSiteUrl - The site the candidate started on
 * @param {{email: string, firstName: string, lastName?: string|null, phone?: string|null}} params.customer
 * @returns {Promise<{sessionId: string}>}
 */
async function createCheckoutSession({
  orderId,
  amount,
  currency,
  description,
  reference,
  returnUrl,
  merchantSiteUrl,
  customer,
}) {
  assertConfigured();

  const body = {
    apiOperation: "INITIATE_CHECKOUT",
    interaction: {
      operation: "PURCHASE",
      merchant: { name: "CITECH Academy", url: merchantSiteUrl },
      displayControl: { billingAddress: "HIDE", customerEmail: "MANDATORY", shipping: "HIDE" },
      returnUrl,
    },
    order: {
      id: orderId,
      amount: Number(amount).toFixed(2),
      currency,
      description: description.slice(0, 127),
      reference,
    },
    customer: {
      email: customer.email,
      firstName: customer.firstName,
      ...(customer.lastName ? { lastName: customer.lastName } : {}),
      ...(customer.phone ? { mobilePhone: customer.phone } : {}),
    },
  };

  let response;
  let data;
  try {
    response = await fetch(merchantUrl("/session"), {
      method: "POST",
      headers: { Authorization: authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    data = await response.json();
  } catch (error) {
    console.error("[MPGS] session request failed:", error.message);
    throw new BadGatewayError("Could not reach the payment gateway. Please try again.");
  }

  if (!response.ok || data?.result === "ERROR" || !data?.session?.id) {
    console.error("[MPGS] session rejected:", JSON.stringify(data?.error || data));
    throw new BadGatewayError(
      data?.error?.explanation || "The payment gateway rejected the request. Please try again."
    );
  }

  return { sessionId: data.session.id };
}

/**
 * The gateway's view of an order.
 * @param {string} orderId
 * @returns {Promise<{status: string|null, isPaid: boolean, isFailed: boolean, amount: number|null, currency: string|null}>}
 *   status is null when the gateway has no such order yet (the candidate left before paying).
 */
async function getOrder(orderId) {
  assertConfigured();

  let response;
  let data;
  try {
    response = await fetch(merchantUrl(`/order/${encodeURIComponent(orderId)}`), {
      method: "GET",
      headers: { Authorization: authHeader() },
    });
    data = await response.json();
  } catch (error) {
    console.error("[MPGS] order lookup failed:", error.message);
    throw new BadGatewayError("Could not reach the payment gateway to confirm the payment. Please try again.");
  }

  if (response.status === 404 || data?.error?.cause === "INVALID_REQUEST") {
    return { status: null, isPaid: false, isFailed: false, amount: null, currency: null };
  }
  if (!response.ok || data?.result === "ERROR") {
    console.error("[MPGS] order lookup rejected:", JSON.stringify(data?.error || data));
    throw new BadGatewayError("The payment gateway could not confirm the payment. Please try again.");
  }

  const status = typeof data.status === "string" ? data.status.toUpperCase() : null;
  return {
    status,
    isPaid: PAID_STATUSES.has(status),
    isFailed: FAILED_STATUSES.has(status),
    amount: data.amount !== undefined ? Number(data.amount) : null,
    currency: data.currency || null,
  };
}

module.exports = {
  isConfigured,
  checkoutScriptUrl,
  createCheckoutSession,
  getOrder,
};
