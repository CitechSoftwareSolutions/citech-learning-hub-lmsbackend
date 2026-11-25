const emailService = require("./email.service");

const PARALLEL_SENDS = 5;

/**
 * Email the WhatsApp group invite to everyone registered for a batch, workshop or mock exam.
 * One address gets one email, however many registrations it holds. A failure for one person
 * never stops the rest; the counts tell the admin who still needs a nudge.
 * @param {Array<{email: string, fullName: string}>} people
 * @param {{groupLabel: string, whatsappUrl: string}} group
 * @returns {Promise<{total: number, sent: number, failed: number}>}
 */
async function sendInvites(people, { groupLabel, whatsappUrl }) {
  const seen = new Set();
  const unique = people.filter((p) => {
    const key = String(p.email || "").trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  let sent = 0;
  let failed = 0;
  for (let i = 0; i < unique.length; i += PARALLEL_SENDS) {
    const results = await Promise.all(
      unique.slice(i, i + PARALLEL_SENDS).map(async (person) => {
        try {
          const result = await emailService.sendWhatsappGroupInvite({
            to: person.email,
            fullName: person.fullName,
            groupLabel,
            whatsappUrl,
          });
          return Boolean(result?.sent);
        } catch {
          return false;
        }
      })
    );
    for (const ok of results) ok ? sent++ : failed++;
  }
  return { total: unique.length, sent, failed };
}

module.exports = { sendInvites };
