/**
 * Where a recording's video comes from. Each recording has exactly one source:
 *
 *   VIMEO / YOUTUBE  plays inside the LMS player
 *   FILE             an uploaded video, kept only as encrypted streaming (see recordingStream.service)
 *   ZOOM             a Zoom cloud recording page; it opens on Zoom, so the LMS cannot protect it
 *   LINK             any other https video page; it opens on its own site
 */
const { BadRequestError } = require("../utils/errors");
const { parseVimeoVideoId } = require("../utils/vimeo");
const { parseYoutubeVideoId, parseZoomLink } = require("../utils/videoLinks");
const recordingStream = require("./recordingStream.service");

const INVALID_VIMEO_MESSAGE =
  "That is not a valid Vimeo link. Paste the video's link from Vimeo, e.g. https://vimeo.com/123456789";
const ZOOM_MEETING_MESSAGE =
  "This Zoom link joins a live class; it is not a recording. Paste the Zoom recording link (it contains /rec/), or upload the video file.";

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const isHost = (url, domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`);

function sourceOf(m) {
  if (m.streamStatus) return "FILE";
  if (m.vimeoVideoId) return "VIMEO";
  if (m.videoLinkUrl) {
    if (parseYoutubeVideoId(m.videoLinkUrl)) return "YOUTUBE";
    return parseZoomLink(m.videoLinkUrl)?.kind === "recording" ? "ZOOM" : "LINK";
  }
  return m.fileUrl ? "FILE" : null;
}

const youtubeIdOf = (m) => (m.videoLinkUrl ? parseYoutubeVideoId(m.videoLinkUrl) : null);

/** The columns for a pasted link: a Vimeo link keeps only its ID, a YouTube link is stored in its plain form */
function linkColumns(value) {
  const text = String(value).trim();
  if (text.length > 1000) throw new BadRequestError("The link is too long");
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new BadRequestError("Enter a full link starting with https://");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new BadRequestError("Enter a full link starting with https://");
  }
  if (isHost(url, "vimeo.com")) {
    const vimeoVideoId = parseVimeoVideoId(text);
    if (!vimeoVideoId) throw new BadRequestError(INVALID_VIMEO_MESSAGE);
    return { vimeoVideoId };
  }
  if (isHost(url, "youtu.be") || isHost(url, "youtube.com") || isHost(url, "youtube-nocookie.com")) {
    const id = parseYoutubeVideoId(text);
    if (!id) throw new BadRequestError("That YouTube link does not open a video. Paste the link of the video itself.");
    return { videoLinkUrl: `https://www.youtube.com/watch?v=${id}` };
  }
  const zoom = parseZoomLink(text);
  if (zoom) {
    if (zoom.kind !== "recording") throw new BadRequestError(ZOOM_MEETING_MESSAGE);
    return { videoLinkUrl: zoom.url };
  }
  return { videoLinkUrl: url.toString() };
}

/**
 * The video a request names, as the columns to save, or null when it names none. An uploaded video is
 * checked and sealed here, so call this last, once everything else about the recording is known to be right.
 */
async function readVideo(body, userId) {
  const named = ["vimeo_video_id", "video_link_url", "upload_token"].filter((field) => !isBlank(body[field]));
  if (named.length === 0) return null;
  if (named.length > 1) throw new BadRequestError("Give one video: a link or a file, not both");

  const none = {
    vimeoVideoId: null, videoLinkUrl: null,
    fileUrl: null, fileName: null, fileSizeBytes: null, mimeType: null,
    streamStatus: null, streamPath: null, streamKey: null, streamError: null,
  };
  if (named[0] === "vimeo_video_id") {
    const vimeoVideoId = parseVimeoVideoId(body.vimeo_video_id);
    if (!vimeoVideoId) throw new BadRequestError(INVALID_VIMEO_MESSAGE);
    return { ...none, vimeoVideoId };
  }
  if (named[0] === "video_link_url") return { ...none, ...linkColumns(body.video_link_url) };
  return { ...none, ...(await recordingStream.finishUpload(body.upload_token, body.segments, userId)) };
}

module.exports = { sourceOf, youtubeIdOf, readVideo };
