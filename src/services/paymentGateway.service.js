/**
 * Online payment gateway abstraction.
 *
 * A gateway exposes `createCheckout(context)` and answers with ONE of:
 *   - { checkoutUrl }        → the student continues on the provider's hosted
 *                              page; the payment stays PENDING until the
 *                              provider confirms it (webhook → settlePayment).
 *   - { settled: "SUCCESS" | "FAILED" } → the provider decided immediately.
 *
 * Which gateway is used is chosen by the PAYMENT_GATEWAY environment variable.
 * It is read on every call (not cached) so it can be switched without a
 * restart of the module graph, and so tests can toggle it.
 *
 *   PAYMENT_GATEWAY=            (empty)  online payment disabled
 *   PAYMENT_GATEWAY=sandbox     instant successful test payments (never in production)
 *
 * To add a real provider, add an entry to GATEWAYS that returns a
 * `{ checkoutUrl }` from createCheckout and add a webhook route that calls
 * paymentService.settlePayment(...) after verifying the provider's signature.
 */

const sandboxGateway = {
  name: "sandbox",
  /**
   * Test provider: every payment succeeds immediately.
   * It exists so the full flow (pending payment → installment marked paid) can
   * be exercised end to end without a merchant account.
   */
  async createCheckout() {
    return { settled: "SUCCESS" };
  },
};

const GATEWAYS = {
  sandbox: sandboxGateway,
};

/**
 * Resolve the configured gateway, or null when online payment is not available.
 * The sandbox gateway is refused in production so it can never grant free payments.
 * @returns {{ name: string, createCheckout: Function } | null}
 */
function getGateway() {
  const name = String(process.env.PAYMENT_GATEWAY || "").trim().toLowerCase();
  if (!name) return null;

  const gateway = GATEWAYS[name];
  if (!gateway) {
    console.error(`[PaymentGateway] Unknown PAYMENT_GATEWAY "${name}". Online payment is disabled.`);
    return null;
  }

  if (name === "sandbox" && process.env.NODE_ENV === "production") {
    console.error("[PaymentGateway] The sandbox gateway is disabled when NODE_ENV=production.");
    return null;
  }

  return gateway;
}

module.exports = { getGateway };
