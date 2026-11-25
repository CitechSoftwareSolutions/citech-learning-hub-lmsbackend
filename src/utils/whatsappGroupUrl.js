const { BadRequestError } = require("./errors");

const WHATSAPP_HOSTS = ["chat.whatsapp.com", "whatsapp.com", "www.whatsapp.com", "wa.me"];

/**
 * The invite link of a WhatsApp group (or channel), as entered by an admin.
 * Blank means "no group". Anything else must be an https WhatsApp address, so the link
 * emailed to students can never point somewhere else.
 * @param {unknown} value
 * @returns {string|null}
 */
function parseWhatsappGroupUrl(value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const text = String(value).trim();
  if (text.length > 300) throw new BadRequestError("WhatsApp group link must be at most 300 characters");
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new BadRequestError("WhatsApp group link must be a valid web address");
  }
  if (url.protocol !== "https:" || !WHATSAPP_HOSTS.includes(url.hostname.toLowerCase())) {
    throw new BadRequestError("WhatsApp group link must be an https://chat.whatsapp.com/... invite link");
  }
  return url.toString();
}

module.exports = { parseWhatsappGroupUrl };
