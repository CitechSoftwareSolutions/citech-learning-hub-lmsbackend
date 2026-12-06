const prisma = require("../config/db");
const { parseVimeoVideoId } = require("../utils/vimeo");
const { BadRequestError, NotFoundError } = require("../utils/errors");
const storageService = require("../services/storage.service");
const recordingStream = require("../services/recordingStream.service");

/** A recording added as a link to another site: https only (YouTube, or any video page) */
function parseVideoLink(value) {
  const text = String(value || "").trim();
  if (text.length > 500) throw new BadRequestError("The link must be at most 500 characters");
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new BadRequestError("Enter a full link starting with https://");
  }
  if (url.protocol !== "https:" || url.username || url.password) throw new BadRequestError("Enter a full link starting with https://");
  return url.toString();
}

/** The YouTube video id of a youtube.com / youtu.be link, or null */
function youtubeId(link) {
  try {
    const u = new URL(link);
    const host = u.hostname.replace(/^www\.|^m\./, "");
    if (host === "youtu.be") return u.pathname.slice(1).split("/")[0] || null;
    if (host === "youtube.com") {
      if (u.searchParams.get("v")) return u.searchParams.get("v");
      const m = u.pathname.match(/^\/(embed|live|shorts)\/([A-Za-z0-9_-]{6,})/);
      return m ? m[2] : null;
    }
  } catch {
    // not a link
  }
  return null;
}

const INVALID_VIMEO_MESSAGE =
  "That is not a valid Vimeo link. Paste the video's link from Vimeo, e.g. https://vimeo.com/123456789";

const RECORDING_INCLUDE = {
  module: { include: { course: true } },
  batch: true,
  uploader: { select: { userId: true, fullName: true } },
};

function positiveInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function isBlank(value) {
  return value === undefined || value === null || String(value).trim() === "";
}

/** "1h 15m" / "45m" / null when the length is not known (it is never guessed) */
function durationLabel(seconds) {
  if (!seconds || seconds <= 0) return null;
  const totalMins = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours === 0) return `${mins}m`;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

function formatRecording(m) {
  return {
    material_id: m.materialId,
    title: m.title,
    description: m.description,
    file_url: m.fileUrl,
    /** Uploaded video, kept only as encrypted streaming: UPLOADING / PROCESSING / READY / FAILED */
    stream_status: m.streamStatus || null,
    stream_error: m.streamError || null,
    /** Played with the viewer's token (see /api/stream); null until processed */
    stream_url: m.streamStatus === "READY" ? `/api/stream/${m.materialId}/playlist.m3u8` : null,
    video_link_url: m.videoLinkUrl || null,
    youtube_video_id: m.videoLinkUrl ? youtubeId(m.videoLinkUrl) : null,
    file_name: m.fileName || null,
    file_size_bytes: m.fileSizeBytes || null,
    mime_type: m.mimeType || null,
    vimeo_video_id: m.vimeoVideoId,
    thumbnail_url: m.thumbnailUrl,
    duration_secs: m.durationSecs,
    duration_label: durationLabel(m.durationSecs),
    version: m.version || 1,
    visibility: m.visibility,
    deadline_at: m.deadlineAt,
    status: m.status,
    uploaded_at: m.uploadedAt,
    module_id: m.moduleId,
    module_name: m.module?.moduleName,
    course_id: m.module?.courseId,
    course_name: m.module?.course?.courseName,
    batch_id: m.batchId,
    batch_name: m.batch?.batchName,
    uploaded_by_name: m.uploader?.fullName,
  };
}

function handleError(res, error, logLabel, fallbackMessage) {
  if (error.statusCode) {
    return res.status(error.statusCode).json({ success: false, message: error.message });
  }
  console.error(`${logLabel} error:`, error);
  return res.status(500).json({ success: false, message: fallbackMessage });
}

/** A date-only deadline ("2026-10-01") lasts through the end of that day */
function parseDeadline(value) {
  if (value === null || value === "") return null;
  const text = String(value).trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T23:59:59.999Z`) : new Date(text);
  if (Number.isNaN(date.getTime())) throw new BadRequestError("Access deadline is not a valid date");
  return date;
}

function parseVisibility(value) {
  const upper = String(value).trim().toUpperCase();
  if (upper !== "VISIBLE" && upper !== "HIDDEN") throw new BadRequestError("Visibility must be VISIBLE or HIDDEN");
  return upper;
}

function parseDuration(value) {
  if (value === null || value === "") return null;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new BadRequestError("Duration must be a positive number of seconds");
  return Math.round(seconds);
}

function parseThumbnail(value) {
  if (value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (!/^https?:\/\/\S+$/i.test(text)) throw new BadRequestError("Thumbnail must be a web address starting with http:// or https://");
  return text;
}

/** The batch and module must exist, and the module must belong to the batch's course */
async function resolveBatchAndModule(batchId, moduleId) {
  const [batch, moduleRow] = await Promise.all([
    prisma.batch.findUnique({ where: { batchId } }),
    prisma.module.findUnique({ where: { moduleId } }),
  ]);
  if (!batch) throw new NotFoundError("Batch not found");
  if (!moduleRow) throw new NotFoundError("Module not found");
  if (moduleRow.courseId !== batch.courseId) {
    throw new BadRequestError("The selected module does not belong to the selected batch's course");
  }
  return { batch, module: moduleRow };
}

/**
 * GET /api/recordings
 * Fetch paginated recordings with filters
 */
async function listRecordings(req, res) {
  try {
    const { search, course_id, batch_id, status, page = 1, limit = 10 } = req.query;

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    const where = { materialType: "VIDEO" };

    if (search && search.trim() !== "") {
      where.title = { contains: search.trim(), mode: "insensitive" };
    }
    if (positiveInt(batch_id)) {
      where.batchId = positiveInt(batch_id);
    }
    if (positiveInt(course_id)) {
      where.module = { courseId: positiveInt(course_id) };
    }
    // A lecturer sees only the batches they teach
    if (Array.isArray(req.lecturerBatchIds)) {
      where.batchId =
        where.batchId !== undefined
          ? req.lecturerBatchIds.includes(where.batchId) ? where.batchId : { in: [] }
          : { in: req.lecturerBatchIds };
    }
    if (status && status.trim() !== "") {
      const upperStatus = status.toUpperCase();
      if (upperStatus === "ACTIVE") {
        where.status = "ACTIVE";
      } else if (upperStatus === "ARCHIVED" || upperStatus === "INACTIVE") {
        where.status = "INACTIVE";
      } else if (upperStatus === "VISIBLE") {
        where.visibility = "VISIBLE";
      } else if (upperStatus === "HIDDEN") {
        where.visibility = "HIDDEN";
      }
    }

    const all = { materialType: "VIDEO", ...(Array.isArray(req.lecturerBatchIds) ? { batchId: { in: req.lecturerBatchIds } } : {}) };
    const [totalCount, materials, total, active, visible, hidden] = await Promise.all([
      prisma.lectureMaterial.count({ where }),
      prisma.lectureMaterial.findMany({
        where,
        skip,
        take: limitNum,
        orderBy: { uploadedAt: "desc" },
        include: RECORDING_INCLUDE,
      }),
      prisma.lectureMaterial.count({ where: all }),
      prisma.lectureMaterial.count({ where: { ...all, status: "ACTIVE" } }),
      prisma.lectureMaterial.count({ where: { ...all, visibility: "VISIBLE" } }),
      prisma.lectureMaterial.count({ where: { ...all, visibility: "HIDDEN" } }),
    ]);

    return res.json({
      success: true,
      data: {
        recordings: materials.map(formatRecording),
        pagination: {
          total: totalCount,
          page: pageNum,
          limit: limitNum,
          total_pages: Math.ceil(totalCount / limitNum) || 1,
        },
        // Counts across every recording (not just the filtered page), for the page header
        summary: { total, active, visible, hidden },
      },
    });
  } catch (error) {
    return handleError(res, error, "listRecordings", "Failed to fetch recordings");
  }
}

/**
 * GET /api/recordings/:id
 * Get single recording details
 */
async function getRecordingById(req, res) {
  try {
    const materialId = positiveInt(req.params.id);
    if (!materialId) {
      return res.status(400).json({ success: false, message: "Invalid recording ID" });
    }

    const material = await prisma.lectureMaterial.findFirst({
      where: { materialId, materialType: "VIDEO" },
      include: RECORDING_INCLUDE,
    });
    if (!material) {
      return res.status(404).json({ success: false, message: "Recording not found" });
    }

    const formatted = formatRecording(material);
    if (material.fileUrl) {
      const key = storageService.extractKeyFromUrl(material.fileUrl);
      if (key) {
        try {
          formatted.file_url = await storageService.getSignedDownloadUrl({
            key,
            inline: true,
            expiresIn: 7200, // 2 hours valid preview URL
          });
        } catch (e) {
          console.warn("Could not generate signed playback URL for recording:", e.message);
        }
      }
    }

    return res.json({ success: true, data: formatted });
  } catch (error) {
    return handleError(res, error, "getRecordingById", "Failed to fetch recording");
  }
}

/**
 * POST /api/recordings
 * Create a recording. Supports video file upload directly to Cloudflare R2 (up to 250MB)
 * OR a Vimeo link.
 */
async function createRecording(req, res) {
  try {
    const {
      title,
      batch_id,
      module_id,
      description,
      vimeo_video_id,
      video_link_url,
      thumbnail_url,
      duration_secs,
      visibility,
      deadline_at,
    } = req.body;

    if (isBlank(title)) throw new BadRequestError("Title is required");
    let videoLinkUrl = null;

    let fileUrl = null;
    let fileName = null;
    let fileSizeBytes = null;
    let mimeType = null;
    let vimeoVideoId = null;

    // Video files are uploaded through /api/recordings/uploads (encrypted streaming); a plain
    // video file is never stored, so this route only takes links.
    if (req.file) {
      throw new BadRequestError("Upload video files with the recording uploader (drag and drop)");
    } else if (!isBlank(vimeo_video_id)) {
      vimeoVideoId = parseVimeoVideoId(vimeo_video_id);
      if (!vimeoVideoId) throw new BadRequestError(INVALID_VIMEO_MESSAGE);
    } else if (!isBlank(video_link_url)) {
      const link = parseVideoLink(video_link_url);
      // A Vimeo link is stored as its video id so it plays in the Vimeo player
      const asVimeo = /vimeo\.com/i.test(link) ? parseVimeoVideoId(link) : null;
      if (asVimeo) vimeoVideoId = asVimeo;
      else videoLinkUrl = link;
    } else {
      throw new BadRequestError("Upload a video, or add a Vimeo / YouTube / video link");
    }

    const batchId = positiveInt(batch_id);
    const moduleId = positiveInt(module_id);
    if (!batchId) throw new BadRequestError("Batch is required");
    if (!moduleId) throw new BadRequestError("Module is required");
    await resolveBatchAndModule(batchId, moduleId);

    const created = await prisma.lectureMaterial.create({
      data: {
        title: String(title).trim(),
        description: isBlank(description) ? null : String(description).trim(),
        batchId,
        moduleId,
        materialType: "VIDEO",
        fileUrl,
        videoLinkUrl,
        fileName,
        fileSizeBytes,
        mimeType,
        vimeoVideoId,
        thumbnailUrl: isBlank(thumbnail_url) ? null : parseThumbnail(thumbnail_url),
        durationSecs: isBlank(duration_secs) ? null : parseDuration(duration_secs),
        version: 1,
        visibility: isBlank(visibility) ? "VISIBLE" : parseVisibility(visibility),
        deadlineAt: isBlank(deadline_at) ? null : parseDeadline(deadline_at),
        uploadedBy: req.user.userId,
        status: "ACTIVE",
      },
      include: RECORDING_INCLUDE,
    });

    return res.status(201).json({
      success: true,
      message: "Recording added successfully",
      data: formatRecording(created),
    });
  } catch (error) {
    return handleError(res, error, "createRecording", "Failed to add recording");
  }
}

/**
 * PUT /api/recordings/:id
 * Update an existing recording (supports uploading a replacement video file or updating Vimeo link)
 */
async function updateRecording(req, res) {
  try {
    const materialId = positiveInt(req.params.id);
    if (!materialId) {
      return res.status(400).json({ success: false, message: "Invalid recording ID" });
    }

    const {
      title,
      batch_id,
      module_id,
      description,
      vimeo_video_id,
      video_link_url,
      thumbnail_url,
      duration_secs,
      visibility,
      deadline_at,
      status,
      version,
    } = req.body;

    const existing = await prisma.lectureMaterial.findFirst({ where: { materialId, materialType: "VIDEO" } });
    if (!existing) {
      return res.status(404).json({ success: false, message: "Recording not found" });
    }

    const data = {};
    if (title !== undefined) {
      if (isBlank(title)) throw new BadRequestError("Title cannot be empty");
      data.title = String(title).trim();
    }
    if (description !== undefined) data.description = isBlank(description) ? null : String(description).trim();

    if (batch_id !== undefined || module_id !== undefined) {
      const batchId = batch_id !== undefined ? positiveInt(batch_id) : existing.batchId;
      const moduleId = module_id !== undefined ? positiveInt(module_id) : existing.moduleId;
      if (!batchId) throw new BadRequestError("Batch is invalid");
      if (!moduleId) throw new BadRequestError("Module is invalid");
      await resolveBatchAndModule(batchId, moduleId);
      data.batchId = batchId;
      data.moduleId = moduleId;
    }

    let replacesStream = false;
    if (req.file) {
      throw new BadRequestError("Upload video files with the recording uploader (drag and drop)");
    } else if (video_link_url !== undefined && !isBlank(video_link_url)) {
      const link = parseVideoLink(video_link_url);
      const asVimeo = /vimeo\.com/i.test(link) ? parseVimeoVideoId(link) : null;
      data.vimeoVideoId = asVimeo || null;
      data.videoLinkUrl = asVimeo ? null : link;
      data.fileUrl = null;
      data.fileName = null;
      data.fileSizeBytes = null;
      data.mimeType = null;
      data.streamStatus = null;
      data.streamPath = null;
      data.streamKey = null;
      replacesStream = true;
    } else if (vimeo_video_id !== undefined && !isBlank(vimeo_video_id)) {
      const vimeoVideoId = parseVimeoVideoId(vimeo_video_id);
      if (!vimeoVideoId) {
        throw new BadRequestError(INVALID_VIMEO_MESSAGE);
      }
      // Delete old file from R2 if present
      if (existing.fileUrl) {
        const oldKey = storageService.extractKeyFromUrl(existing.fileUrl);
        if (oldKey) {
          await storageService.deleteFile(oldKey);
        }
      }
      data.vimeoVideoId = vimeoVideoId;
      data.videoLinkUrl = null;
      data.streamStatus = null;
      data.streamPath = null;
      data.streamKey = null;
      replacesStream = true;
      data.fileUrl = null;
      data.fileName = null;
      data.fileSizeBytes = null;
      data.mimeType = null;
    }

    if (thumbnail_url !== undefined) data.thumbnailUrl = parseThumbnail(thumbnail_url === "" ? null : thumbnail_url);
    if (duration_secs !== undefined) data.durationSecs = parseDuration(duration_secs);
    if (visibility !== undefined) data.visibility = parseVisibility(visibility);
    if (deadline_at !== undefined) data.deadlineAt = parseDeadline(deadline_at);
    if (status !== undefined) {
      const upper = String(status).trim().toUpperCase();
      if (!["ACTIVE", "INACTIVE", "ARCHIVED"].includes(upper)) throw new BadRequestError("Status must be ACTIVE or INACTIVE");
      data.status = upper === "ACTIVE" ? "ACTIVE" : "INACTIVE";
    }
    if (version !== undefined) {
      const versionNumber = positiveInt(version);
      if (!versionNumber) throw new BadRequestError("Version must be a positive whole number");
      data.version = versionNumber;
    }

    const updated = await prisma.lectureMaterial.update({
      where: { materialId },
      data,
      include: RECORDING_INCLUDE,
    });
    // The encrypted stream was replaced by a link: remove it from storage
    if (replacesStream && existing.streamPath) await recordingStream.deleteStream(existing);

    return res.json({
      success: true,
      message: "Recording updated successfully",
      data: formatRecording(updated),
    });
  } catch (error) {
    return handleError(res, error, "updateRecording", "Failed to update recording");
  }
}

/**
 * DELETE /api/recordings/:id
 * Delete recording and clean up stored R2 video if applicable
 */
async function deleteRecording(req, res) {
  try {
    const materialId = positiveInt(req.params.id);
    if (!materialId) {
      return res.status(400).json({ success: false, message: "Invalid recording ID" });
    }

    const existing = await prisma.lectureMaterial.findFirst({ where: { materialId, materialType: "VIDEO" } });
    if (!existing) {
      return res.status(404).json({ success: false, message: "Recording not found" });
    }

    // Clean up R2 video file if exists
    if (existing.fileUrl) {
      const key = storageService.extractKeyFromUrl(existing.fileUrl);
      if (key) {
        await storageService.deleteFile(key);
      }
    }

    await recordingStream.deleteStream(existing);
    await prisma.lectureMaterial.delete({ where: { materialId } });

    return res.json({
      success: true,
      message: "Recording deleted successfully",
    });
  } catch (error) {
    return handleError(res, error, "deleteRecording", "Failed to delete recording");
  }
}

module.exports = {
  listRecordings,
  getRecordingById,
  createRecording,
  updateRecording,
  deleteRecording,
};
