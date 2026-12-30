/**
 * YouTube and Zoom links for recordings (Vimeo has its own file, vimeo.js).
 */
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function toUrl(input) {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

const isHost = (url, domain) => {
  const host = url.hostname.toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
};

/** The video ID in a YouTube link (watch, youtu.be, live, shorts, embed), or null */
function parseYoutubeVideoId(input) {
  const url = toUrl(input);
  if (!url) return null;
  const segments = url.pathname.split("/").filter(Boolean);
  let id = null;
  if (isHost(url, "youtu.be")) id = segments[0];
  else if (isHost(url, "youtube.com") || isHost(url, "youtube-nocookie.com")) {
    id = ["embed", "live", "shorts", "v"].includes(segments[0]) ? segments[1] : url.searchParams.get("v");
  }
  return id && YOUTUBE_ID.test(id) ? id : null;
}

/**
 * A Zoom link: { kind: "recording", url } for a cloud recording page, { kind: "other" } for any other
 * Zoom address (usually the link to join a meeting), or null when it is not Zoom.
 */
function parseZoomLink(input) {
  const url = toUrl(input);
  if (!url || !(isHost(url, "zoom.us") || isHost(url, "zoom.com"))) return null;
  if (!/^\/rec\/(share|play|component-page)\/.+/.test(url.pathname) || url.username || url.password) return { kind: "other" };
  url.protocol = "https:";
  return { kind: "recording", url: url.href };
}

/** The title and thumbnail YouTube publishes, and whether the video may play on other sites */
async function fetchYoutubeDetails(videoId) {
  const page = `https://www.youtube.com/watch?v=${videoId}`;
  const empty = { found: false, embedAllowed: false, title: null, description: null, thumbnailUrl: null, durationSecs: null };
  try {
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(page)}`, {
      signal: AbortSignal.timeout(8000),
    });
    // YouTube answers 401 for a video that exists but is private or may not be embedded
    if (res.status === 401 || res.status === 403) return { ...empty, found: true };
    if (!res.ok) return empty;
    const body = await res.json();
    return {
      ...empty,
      found: true,
      embedAllowed: true,
      title: typeof body.title === "string" ? body.title.trim() || null : null,
      thumbnailUrl: /^https:\/\//.test(body.thumbnail_url || "") ? body.thumbnail_url : null,
    };
  } catch {
    return empty;
  }
}

module.exports = { parseYoutubeVideoId, parseZoomLink, fetchYoutubeDetails };
