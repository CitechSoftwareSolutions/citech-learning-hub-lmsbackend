const crypto = require("crypto");
const settingsRepository = require("../repositories/settings.repository");
const { BadRequestError } = require("../utils/errors");

/**
 * The academy's bank accounts, as set by an admin in Settings → Payments. Every payment is
 * made by bank transfer: candidates pay into any of these accounts and upload the slip.
 *
 * Stored in the payment settings as `bankAccounts` (a list). Settings saved before the list
 * existed kept one account in bankName / bankBranch / bankAccountName / bankAccountNumber;
 * that account is read as the list's only entry. Those four fields are kept in step with the
 * first account, so anything still reading them sees the main account.
 */

const MAX_ACCOUNTS = 10;
const text = (v, max = 120) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** One account as stored and shown */
function cleanAccount(a = {}) {
  return {
    id: text(a.id, 40) || crypto.randomUUID(),
    label: text(a.label, 60),
    bankName: text(a.bankName),
    bankBranch: text(a.bankBranch),
    accountName: text(a.accountName),
    accountNumber: text(a.accountNumber, 40),
  };
}

/** The accounts in the payment settings, falling back to the single account saved before lists */
function accountsFrom(payment = {}) {
  if (Array.isArray(payment.bankAccounts)) {
    return payment.bankAccounts.map(cleanAccount).filter((a) => a.bankName && a.accountNumber);
  }
  const legacy = cleanAccount({
    id: "main",
    bankName: payment.bankName,
    bankBranch: payment.bankBranch,
    accountName: payment.bankAccountName,
    accountNumber: payment.bankAccountNumber,
  });
  return legacy.bankName && legacy.accountNumber ? [legacy] : [];
}

/**
 * Check the accounts an admin is saving and return the payment-settings fields to store.
 * @param {Array} list
 */
function prepareAccounts(list) {
  if (!Array.isArray(list)) throw new BadRequestError("Bank accounts must be a list");
  if (list.length > MAX_ACCOUNTS) throw new BadRequestError(`You can add at most ${MAX_ACCOUNTS} bank accounts`);
  const accounts = list.map(cleanAccount);
  accounts.forEach((a, i) => {
    if (!a.bankName) throw new BadRequestError(`Bank account ${i + 1}: enter the bank name`);
    if (!a.accountNumber) throw new BadRequestError(`Bank account ${i + 1}: enter the account number`);
    if (!/^[0-9A-Za-z\s-]{3,40}$/.test(a.accountNumber)) {
      throw new BadRequestError(`Bank account ${i + 1}: the account number must be 3 to 40 letters, numbers, spaces or dashes`);
    }
  });
  const keys = accounts.map((a) => `${a.bankName.toLowerCase()}|${a.accountNumber.replace(/[\s-]/g, "")}`);
  if (new Set(keys).size !== keys.length) throw new BadRequestError("The same bank account is listed twice");
  const main = accounts[0];
  return {
    bankAccounts: accounts,
    bankName: main?.bankName ?? "",
    bankBranch: main?.bankBranch ?? "",
    bankAccountName: main?.accountName ?? "",
    bankAccountNumber: main?.accountNumber ?? "",
  };
}

async function getBankDetails() {
  const settings = await settingsRepository.getSystemSettings();
  const p = settings?.payment || {};
  const accounts = accountsFrom(p);
  const main = accounts[0] || null;
  return {
    accounts,
    instructions: text(p.bankInstructions, 1000),
    configured: accounts.length > 0,
    // The first account, for screens that show one account
    bankName: main?.bankName ?? "",
    bankBranch: main?.bankBranch ?? "",
    accountName: main?.accountName ?? "",
    accountNumber: main?.accountNumber ?? "",
  };
}

const bankLine = (a) => `${a.bankName}${a.bankBranch ? ` (${a.bankBranch})` : ""}`;

/** Rows for emails: [label, value] */
async function bankDetailRows() {
  const { accounts } = await getBankDetails();
  if (accounts.length === 0) return [];
  if (accounts.length === 1) {
    const a = accounts[0];
    return [
      ["Bank", a.bankName],
      ...(a.bankBranch ? [["Branch", a.bankBranch]] : []),
      ...(a.accountName ? [["Account name", a.accountName]] : []),
      ["Account number", a.accountNumber],
    ];
  }
  // Several accounts: one row each, e.g. "Commercial Bank (Colombo)" -> "1234567 · CITECH Pvt Ltd"
  return accounts.map((a) => [
    a.label || bankLine(a),
    [a.label ? bankLine(a) : null, a.accountNumber, a.accountName || null].filter(Boolean).join(" · "),
  ]);
}

module.exports = { getBankDetails, bankDetailRows, prepareAccounts, accountsFrom };
