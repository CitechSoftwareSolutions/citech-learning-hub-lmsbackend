const settingsRepository = require("../repositories/settings.repository");

/**
 * The academy's bank account, as set by an admin in Settings → Payments. Every payment is
 * made by bank transfer: candidates pay into this account and upload the slip.
 */
async function getBankDetails() {
  const settings = await settingsRepository.getSystemSettings();
  const p = settings?.payment || {};
  const text = (v) => (typeof v === "string" ? v.trim() : "");
  const details = {
    bankName: text(p.bankName),
    bankBranch: text(p.bankBranch),
    accountName: text(p.bankAccountName),
    accountNumber: text(p.bankAccountNumber),
    instructions: text(p.bankInstructions),
  };
  return { ...details, configured: Boolean(details.bankName && details.accountNumber) };
}

/** Rows for emails: [label, value] */
async function bankDetailRows() {
  const d = await getBankDetails();
  if (!d.configured) return [];
  return [
    ["Bank", d.bankName],
    ...(d.bankBranch ? [["Branch", d.bankBranch]] : []),
    ...(d.accountName ? [["Account name", d.accountName]] : []),
    ["Account number", d.accountNumber],
  ];
}

module.exports = { getBankDetails, bankDetailRows };
