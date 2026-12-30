const emailService = require("./email.service");
const bankTransfer = require("./bankTransfer.service");

/**
 * Emails for paying by bank transfer, from people registering on the website (a course or a
 * workshop): how to pay, slip received, slip not accepted, and the notice to the admin.
 * They use the same layout as the other booking emails.
 */

const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const money = (amount, currencyCode) =>
  `${currencyCode} ${Number(amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The short code people write on the bank transfer (the first part of the registration's reference) */
const shortRef = (reference) => String(reference).slice(0, 8).toUpperCase();
const mono = (v) => `<span style="font-family: monospace; font-size: 12px;">${escapeHtml(v)}</span>`;
const textRows = (rows) => rows.map(([k, v]) => `${k.padEnd(15)}: ${v}`).join("\n");

function send({ to, subject, title, fullName, introHtml, introText, boxTitle, rows, button, footer, label }) {
  const html = emailService._mockExamEmailHtml({
    title,
    fullName,
    introHtml,
    boxTitle,
    rows: rows.map(([k, v, strong]) => [k, strong === "raw" ? v : escapeHtml(v), strong === true]),
    button,
    footerHtml: escapeHtml(footer),
  });
  const text = `Dear ${fullName},

${introText}

${textRows(rows.map(([k, v, strong]) => [k, strong === "raw" ? String(v).replace(/<[^>]+>/g, "") : v]))}
${button ? `\n${button.label}: ${button.url}\n` : ""}
${footer}

Regards,
CITECH Learning Hub
`;
  return emailService._sendMockExamEmail({ to, subject, html, text, label });
}

/**
 * Registration received: how to pay by bank transfer and where to upload the slip.
 * @param {{to, fullName, itemLabel, kindLabel, amount, currencyCode, reference, uploadUrl, extraRows?}} p
 */
async function sendPaymentInstructions(p) {
  const bankRows = await bankTransfer.bankDetailRows();
  const details = await bankTransfer.getBankDetails();
  const intro = `Your registration for ${p.itemLabel} was received. To confirm your place, pay by bank transfer and upload a photo or PDF of the bank slip using the button below.`;
  return send({
    to: p.to,
    subject: `Registration received - pay by bank transfer - ${p.itemLabel}`,
    title: `${p.kindLabel} Registration Received`,
    fullName: p.fullName,
    introHtml: escapeHtml(intro),
    introText: intro,
    boxTitle: "Payment details",
    rows: [
      [p.kindLabel, p.itemLabel],
      ...(p.extraRows || []),
      ["Amount to pay", money(p.amount, p.currencyCode), true],
      ...bankRows,
      ["Payment reference", mono(shortRef(p.reference)), "raw"],
    ],
    button: { label: "Upload Bank Slip", url: p.uploadUrl },
    footer:
      (details.instructions ? `${details.instructions} ` : "") +
      (bankRows.length ? "" : "Our team will send you the bank account details. ") +
      "Once the slip is checked you will receive a confirmation email.",
    label: `${p.kindLabel} bank transfer instructions`,
  });
}

/** Registered but no accepted slip yet: what is left to do, how to pay and where to upload the slip */
async function sendRegistrationReminder(p) {
  const bankRows = await bankTransfer.bankDetailRows();
  const details = await bankTransfer.getBankDetails();
  const intro = p.slipRejected
    ? `Your place for ${p.itemLabel} is not confirmed yet, because the bank slip you sent could not be accepted. Please upload a new slip using the button below.`
    : `Thank you for registering for ${p.itemLabel}. We have not received your bank slip yet, so your place is not confirmed. Please pay by bank transfer and upload a photo or PDF of the slip using the button below.`;
  return send({
    to: p.to,
    subject: `Reminder: upload your bank slip - ${p.itemLabel}`,
    title: "Payment Reminder",
    fullName: p.fullName,
    introHtml: escapeHtml(intro),
    introText: intro,
    boxTitle: "Payment details",
    rows: [
      [p.kindLabel, p.itemLabel],
      ...(p.extraRows || []),
      ["Amount to pay", money(p.amount, p.currencyCode), true],
      ...bankRows,
      ["Payment reference", mono(shortRef(p.reference)), "raw"],
    ],
    button: { label: "Upload Bank Slip", url: p.uploadUrl },
    footer:
      (details.instructions ? `${details.instructions} ` : "") +
      (bankRows.length ? "" : "Our team will send you the bank account details. ") +
      "If you have already paid, you only need to upload the slip.",
    label: `${p.kindLabel} payment reminder`,
  });
}

/** The slip arrived and is waiting for review */
async function sendSlipReceived({ to, fullName, itemLabel, kindLabel, amount, currencyCode, reference, statusUrl }) {
  const intro = `We received your bank slip for ${itemLabel}. Our team will check it shortly; you will get an email as soon as it is approved.`;
  return send({
    to,
    subject: `Bank slip received - ${itemLabel}`,
    title: "Bank Slip Received",
    fullName,
    introHtml: escapeHtml(intro),
    introText: intro,
    boxTitle: "Your payment",
    rows: [
      [kindLabel, itemLabel],
      ["Amount", money(amount, currencyCode), true],
      ["Payment reference", mono(shortRef(reference)), "raw"],
      ["Status", "Waiting for approval"],
    ],
    button: statusUrl ? { label: "View Registration", url: statusUrl } : undefined,
    footer: "Checking a slip usually takes less than one working day.",
    label: `${kindLabel} slip received`,
  });
}

/** The slip was not accepted: the reason and a link to send a new one */
async function sendSlipRejected({ to, fullName, itemLabel, kindLabel, reason, reference, uploadUrl }) {
  const intro = `We could not accept the bank slip you sent for ${itemLabel}. Please check the reason below and upload a new slip.`;
  return send({
    to,
    subject: `Action needed: bank slip not accepted - ${itemLabel}`,
    title: "Bank Slip Not Accepted",
    fullName,
    introHtml: escapeHtml(intro),
    introText: intro,
    boxTitle: "Details",
    rows: [
      [kindLabel, itemLabel],
      ["Reason", reason, true],
      ["Payment reference", mono(shortRef(reference)), "raw"],
    ],
    button: { label: "Upload a New Slip", url: uploadUrl },
    footer: "If you think this is a mistake, reply to this email and our team will help.",
    label: `${kindLabel} slip rejected`,
  });
}

/** To the admin: a slip is waiting in Bank Slips */
async function sendSlipAdminNotice({ to, candidate, itemLabel, kindLabel, amount, currencyCode, reviewUrl }) {
  if (!to) return { sent: false, error: "No admin address" };
  const intro = `${candidate} uploaded a bank slip for ${itemLabel}. Please review it in Bank Slips.`;
  return send({
    to,
    subject: `New bank slip to review - ${itemLabel}`,
    title: "Bank Slip To Review",
    fullName: "CITECH team",
    introHtml: escapeHtml(intro),
    introText: intro,
    boxTitle: "Slip",
    rows: [
      ["From", candidate],
      [kindLabel, itemLabel],
      ["Amount", money(amount, currencyCode), true],
    ],
    button: { label: "Review in Bank Slips", url: reviewUrl },
    footer: "Approving the slip confirms the registration and emails the candidate automatically.",
    label: `${kindLabel} slip admin notice`,
  });
}

/** A reminder of what a student owes: every chosen installment, with due dates and the bank details */
async function sendDueReminder({ to, fullName, items, payUrl }) {
  const bankRows = await bankTransfer.bankDetailRows();
  const overdue = items.some((i) => i.overdue);
  const total = items.reduce((s, i) => s + i.amountDue, 0);
  const currency = items[0]?.currencyCode || "LKR";
  const dateText = (d) =>
    new Date(d).toLocaleDateString("en-GB", { timeZone: "Asia/Colombo", day: "numeric", month: "long", year: "numeric" });
  const intro = overdue
    ? "You have a payment that is past its due date. Access to the course stays paused until it is paid, so please settle it as soon as you can."
    : "This is a friendly reminder that a payment for your course is due soon.";
  return send({
    to,
    subject: overdue ? "Payment overdue - please pay to keep your course access" : "Reminder: your next payment is due soon",
    title: overdue ? "Payment Overdue" : "Payment Due Soon",
    fullName,
    introHtml: escapeHtml(intro),
    introText: intro,
    boxTitle: "What you owe",
    rows: [
      ...items.map((i) => [
        `${i.course.courseName} #${i.installmentNo}`,
        `${money(i.amountDue, i.currencyCode)} · ${i.overdue ? `overdue since ${dateText(i.dueDate)}` : `due ${dateText(i.dueDate)}`}`,
      ]),
      ["Total", money(total, currency), true],
      ...bankRows,
    ],
    button: { label: "Pay in the LMS", url: payUrl },
    footer: "Pay by bank transfer and upload the slip in the LMS under Payments. If you have already paid, please ignore this email.",
    label: overdue ? "Overdue payment reminder" : "Payment due reminder",
  });
}

module.exports = { sendDueReminder, sendRegistrationReminder, shortRef, sendPaymentInstructions, sendSlipReceived, sendSlipRejected, sendSlipAdminNotice };
