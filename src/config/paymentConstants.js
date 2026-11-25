/**
 * Values shared by the online-payment and bank-slip flows.
 */

/** Method recorded for payments made through a gateway */
const ONLINE_PAYMENT_METHOD = "Online";

/** Method recorded for payments proven by an uploaded bank-transfer slip */
const BANK_TRANSFER_METHOD = "Bank Transfer";

/**
 * A pending ONLINE payment blocks a retry for this long, then it is treated as
 * abandoned. Pending bank slips never expire: they wait for an admin.
 */
const PENDING_PAYMENT_TTL_MS = 15 * 60 * 1000;

/**
 * Prisma waits only 2s to start a transaction and 5s to finish one. The hosted database
 * is a few hundred ms away per query, and the first request after a quiet spell must open
 * a fresh connection first (seconds), so the defaults fail for no real reason.
 */
const PAYMENT_TRANSACTION_OPTIONS = { maxWait: 15000, timeout: 30000 };

/** Largest bank slip a student may upload, in bytes (MAX_SLIP_SIZE_MB, default 8) */
function maxSlipBytes() {
  const mb = Number(process.env.MAX_SLIP_SIZE_MB);
  // Whole bytes: multer rejects a fractional limit
  return Math.floor((Number.isFinite(mb) && mb > 0 ? mb : 8) * 1024 * 1024);
}

module.exports = {
  ONLINE_PAYMENT_METHOD,
  BANK_TRANSFER_METHOD,
  PENDING_PAYMENT_TTL_MS,
  PAYMENT_TRANSACTION_OPTIONS,
  maxSlipBytes,
};
