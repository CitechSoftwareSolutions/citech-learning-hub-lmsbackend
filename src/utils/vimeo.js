/**
 * Recordings are hosted on Vimeo, and only the numeric video ID is stored. Admins paste whatever Vimeo
 * gives them, so the ID is pulled out of any of these:
 *
 *   https://vimeo.com/123456789?share=copy&fl=sv&fe=ci        (the share link)
 *   https://vimeo.com/123456789/abcdef1234                    (unlisted link; the hash is dropped)
 *   https://player.vimeo.com/video/123456789?h=abcdef1234     (embed link)
 *   https://vimeo.com/channels/staffpicks/123456789
 *   https://vimeo.com/groups/name/videos/123456789
 *   https://vimeo.com/manage/videos/123456789
 *   123456789                                                 (the bare ID)
 *
 * Anything else (another site, a Vimeo folder / showcase page, plain text) is not a video reference.
 */

const VIDEO_ID = /^\d{6,15}$/;

/**
 * @param {unknown} input
 * @returns {string|null} the Vimeo video ID, or null when the input does not point at a Vimeo video
 */
function parseVimeoVideoId(input) {
  if (input === undefined || input === null) return null;
  const raw = String(input).trim();
  if (!raw) return null;
  if (VIDEO_ID.test(raw)) return raw;

  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;

  const host = url.hostname.toLowerCase();
  if (host !== "vimeo.com" && !host.endsWith(".vimeo.com")) return null;

  const segments = url.pathname.split("/").filter(Boolean);

  // .../video/ID and .../videos/ID: the ID follows the word (player embeds, groups, manage, showcases)
  for (let i = 0; i < segments.length - 1; i++) {
    if ((segments[i] === "video" || segments[i] === "videos") && VIDEO_ID.test(segments[i + 1])) {
      return segments[i + 1];
    }
  }
  // vimeo.com/ID and vimeo.com/ID/hash: the first path segment is the ID (a hash after it is never used)
  if (VIDEO_ID.test(segments[0] || "")) return segments[0];
  // vimeo.com/channels/name/ID
  if (segments[0] === "channels" && VIDEO_ID.test(segments[2] || "")) return segments[2];

  return null;
}

module.exports = { parseVimeoVideoId };
