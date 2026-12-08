const prisma = require("../config/db");
const paymentAccessService = require("../services/paymentAccess.service");
const storageService = require("../services/storage.service");

/**
 * The student a request is for: always the signed-in student. An administrator may look through one
 * particular student's eyes with ?student_id=. A request is never defaulted to some other student.
 */
async function resolveStudentFromReq(req) {
  const user = req.user;
  if (!user) return null;

  let where = null;
  if (user.role === "STUDENT") {
    where = user.studentId ? { studentId: Number(user.studentId) } : { userId: Number(user.userId) };
  } else if (user.role === "ADMIN" && Number.isInteger(Number(req.query?.student_id)) && Number(req.query.student_id) > 0) {
    where = { studentId: Number(req.query.student_id) };
  }
  if (!where) return null;

  return await prisma.student.findUnique({ where, include: { user: true } });
}

const NOT_A_STUDENT_MESSAGE = "A student account is required to view recordings";

/** The batches this student can currently open: enrolled, not suspended, and with access switched on */
async function accessibleBatchIds(studentId) {
  const enrollments = await prisma.enrollment.findMany({
    where: { studentId, accessStatus: "OPEN", status: { in: ["ACTIVE", "COMPLETED"] } },
    select: { batchId: true },
  });
  return enrollments.map((e) => e.batchId);
}

/** A recording is for students only while it is active, visible, in one of their batches and before its access deadline */
function studentVisibleWhere(batchIds, now) {
  return {
    materialType: "VIDEO",
    status: "ACTIVE",
    visibility: "VISIBLE",
    batchId: { in: batchIds },
    AND: [
      { OR: [{ deadlineAt: null }, { deadlineAt: { gt: now } }] },
      // An uploaded video appears once it has been processed into encrypted streaming
      { OR: [{ streamStatus: null }, { streamStatus: "READY" }] },
    ],
  };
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

function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

/**
 * GET /api/students/recordings or /api/student-portal/recordings
 * Fetch lecture recordings for student dashboard ("Learn")
 */
async function getStudentRecordings(req, res) {
  try {
    const moduleIdInput = req.query.module_id;
    const search = req.query.search;

    const student = await resolveStudentFromReq(req);
    if (!student) {
      return res.status(403).json({ success: false, message: NOT_A_STUDENT_MESSAGE });
    }
    const studentId = student.studentId;

    // Only the recordings of the student's own batches
    const where = studentVisibleWhere(await accessibleBatchIds(studentId), new Date());

    if (moduleIdInput && !isNaN(Number(moduleIdInput))) {
      where.moduleId = Number(moduleIdInput);
    }

    if (search && search.trim() !== "") {
      where.title = {
        contains: search.trim(),
        mode: "insensitive",
      };
    }

    const materials = await prisma.lectureMaterial.findMany({
      where,
      orderBy: { uploadedAt: "desc" },
      include: {
        module: {
          include: {
            course: true,
          },
        },
        materialProgress: {
          where: studentId ? { studentId } : undefined,
        },
      },
    });

    const accessEval = studentId ? await paymentAccessService.evaluateStudentAccess(studentId) : null;

    const formattedRecordings = materials.map((m) => {
      const prog = m.materialProgress && m.materialProgress.length > 0 ? m.materialProgress[0] : null;
      const durationSecs = m.durationSecs || 0;
      const watchedSecs = prog ? prog.watchedSecs || 0 : 0;
      const isCompleted = prog ? prog.isCompleted : false;

      let watchedPct = 0;
      if (isCompleted) {
        watchedPct = 100;
      } else if (durationSecs > 0 && watchedSecs > 0) {
        watchedPct = Math.min(99, Math.round((watchedSecs / durationSecs) * 100));
      }

      const durationLabel = formatDuration(durationSecs);
      const access = paymentAccessService.checkMaterialAccess(m, accessEval);
      const isLocked = !access.isAccessible;

      return {
        material_id: m.materialId,
        title: m.title,
        description: m.description,
        file_url: isLocked ? "" : m.fileUrl,
        thumbnail_url: m.thumbnailUrl,
        duration_secs: durationSecs,
        duration_label: durationLabel,
        module_id: m.moduleId,
        module_name: m.module?.moduleName || "",
        course_id: m.module?.course?.courseId ?? null,
        course_name: m.module?.course?.courseName || "",
        category: m.module?.moduleName
          ? m.module.moduleName.includes(":")
            ? m.module.moduleName.split(":")[1].trim()
            : m.module.moduleName
          : "General",
        watched_pct: watchedPct,
        watched_secs: watchedSecs,
        is_completed: isCompleted,
        is_locked: isLocked,
        lock_reason: access.lockReason || null,
      };
    });

    // The student's courses, so the page can ask "which course?" first (as Course Materials does).
    // Every course they can open is listed, with or without recordings yet.
    const enrollments = await prisma.enrollment.findMany({
      where: { studentId, accessStatus: "OPEN", status: { in: ["ACTIVE", "COMPLETED"] } },
      orderBy: { enrolledAt: "desc" },
      select: {
        batch: {
          select: {
            batchName: true,
            course: { select: { courseId: true, courseName: true, coverImageKey: true, durationWeeks: true } },
          },
        },
      },
    });
    const countByCourse = new Map();
    for (const r of formattedRecordings) {
      if (r.course_id !== null) countByCourse.set(r.course_id, (countByCourse.get(r.course_id) || 0) + 1);
    }
    const courses = [];
    for (const e of enrollments) {
      const c = e.batch?.course;
      if (!c || courses.some((x) => x.course_id === c.courseId)) continue;
      courses.push({
        course_id: c.courseId,
        course_name: c.courseName,
        cover_image_key: c.coverImageKey || null,
        duration_weeks: c.durationWeeks || null,
        batch_name: e.batch.batchName,
        recording_count: countByCourse.get(c.courseId) || 0,
      });
    }

    return res.json({
      success: true,
      data: {
        courses,
        student_name: student?.user?.fullName || "",
        student_code: student?.studentCode || (student?.studentId ? `STU-${student.studentId}` : ""),
        student_id: student?.studentCode || (student?.studentId ? `STU-${student.studentId}` : ""),
        phone_number: student?.user?.phone || student?.guardianPhone || "",
        has_overdue_payment: accessEval?.hasOverduePayment || false,
        overdue_installments: accessEval?.overdueInstallments || [],
        recordings: formattedRecordings,
      },
    });
  } catch (error) {
    console.error("getStudentRecordings error:", error);
    return res.status(500).json({ success: false, message: "Failed to fetch student recordings" });
  }
}

/**
 * GET /api/students/recordings/:id or /api/student-portal/recordings/:id
 * Get single recording details for high restricted secure player
 */
async function getStudentRecordingById(req, res) {
  try {
    const materialId = Number(req.params.id);

    if (isNaN(materialId)) {
      return res.status(400).json({ success: false, message: "Invalid recording ID" });
    }

    const student = await resolveStudentFromReq(req);
    if (!student) {
      return res.status(403).json({ success: false, message: NOT_A_STUDENT_MESSAGE });
    }
    const studentId = student.studentId;
    const visibleToStudent = studentVisibleWhere(await accessibleBatchIds(studentId), new Date());

    const material = await prisma.lectureMaterial.findFirst({
      where: { materialId, ...visibleToStudent },
      include: {
        module: {
          include: {
            course: true,
          },
        },
        materialProgress: {
          where: studentId ? { studentId } : undefined,
        },
      },
    });

    if (!material) {
      return res.status(404).json({ success: false, message: "Recording not found" });
    }

    const accessEval = studentId ? await paymentAccessService.evaluateStudentAccess(studentId) : null;
    const access = paymentAccessService.checkMaterialAccess(material, accessEval);

    if (!access.isAccessible) {
      return res.status(403).json({
        success: false,
        message: "This lecture recording is locked because an installment payment is pending. Please settle your installment to unlock.",
        is_payment_locked: true,
        lock_reason: "PAYMENT_OVERDUE",
        overdue_installments: accessEval?.overdueInstallments || [],
      });
    }

    // Fetch sibling module recordings for right sidebar list
    const moduleRecordings = await prisma.lectureMaterial.findMany({
      where: { moduleId: material.moduleId, ...visibleToStudent },
      orderBy: { uploadedAt: "asc" },
      include: {
        materialProgress: {
          where: studentId ? { studentId } : undefined,
        },
      },
    });

    const prog = material.materialProgress && material.materialProgress.length > 0 ? material.materialProgress[0] : null;

    const formattedModuleRecordings = moduleRecordings.map((m) => {
      const mProg = m.materialProgress && m.materialProgress.length > 0 ? m.materialProgress[0] : null;
      const durationLabel = formatDuration(m.durationSecs || 0);
      const mAccess = paymentAccessService.checkMaterialAccess(m, accessEval);
      const isLocked = !mAccess.isAccessible;

      return {
        material_id: m.materialId,
        title: m.title,
        thumbnail_url: m.thumbnailUrl,
        duration_label: durationLabel,
        is_completed: mProg ? mProg.isCompleted : false,
        is_active: m.materialId === materialId,
        is_locked: isLocked,
      };
    });

    const completedCount = formattedModuleRecordings.filter((m) => m.is_completed).length;

    let playbackUrl = material.fileUrl || "";
    if (material.fileUrl) {
      const key = storageService.extractKeyFromUrl(material.fileUrl);
      if (key) {
        try {
          playbackUrl = await storageService.getSignedDownloadUrl({
            key,
            inline: true,
            expiresIn: 7200, // 2 hours valid playback URL
          });
        } catch (e) {
          console.warn("Could not generate signed playback URL, falling back to stored URL:", e.message);
        }
      }
    }

    return res.json({
      success: true,
      data: {
        recording: {
          material_id: material.materialId,
          title: material.title,
          description: material.description,
          file_url: material.streamStatus === "READY" ? "" : playbackUrl,
          vimeo_video_id: material.vimeoVideoId || null,
          /** Encrypted stream: played with the viewer's token in the Authorization header */
          stream_url: material.streamStatus === "READY" ? `/api/stream/${material.materialId}/playlist.m3u8` : null,
          video_link_url: material.videoLinkUrl || null,
          youtube_video_id: material.videoLinkUrl ? youtubeId(material.videoLinkUrl) : null,
          thumbnail_url: material.thumbnailUrl,
          duration_secs: material.durationSecs || 0,
          module_id: material.moduleId,
          module_name: material.module?.moduleName || "",
          course_name: material.module?.course?.courseName || "",
          watched_secs: prog ? prog.watchedSecs || 0 : 0,
          is_completed: prog ? prog.isCompleted : false,
        },
        watermark: {
          student_name: student?.user?.fullName || "",
          student_code: student?.studentCode || (student?.studentId ? `STU-${student.studentId}` : ""),
          student_id: student?.studentCode || (student?.studentId ? `STU-${student.studentId}` : ""),
          phone_number: student?.user?.phone || student?.guardianPhone || "",
        },
        module_sidebar: {
          recordings: formattedModuleRecordings,
          total_count: formattedModuleRecordings.length,
          completed_count: completedCount,
          progress_pct:
            formattedModuleRecordings.length > 0
              ? Math.round((completedCount / formattedModuleRecordings.length) * 100)
              : 0,
        },
      },
    });
  } catch (error) {
    console.error("getStudentRecordingById error:", error);
    return res.status(500).json({ success: false, message: "Failed to fetch student recording player data" });
  }
}

/**
 * POST /api/students/recordings/:id/progress or /api/student-portal/recordings/:id/progress
 * Update student watch progress
 */
async function saveStudentRecordingProgress(req, res) {
  try {
    const materialId = Number(req.params.id);
    const { watched_secs = 0, is_completed = false } = req.body;

    if (isNaN(materialId)) {
      return res.status(400).json({ success: false, message: "Invalid recording ID" });
    }

    const student = await resolveStudentFromReq(req);
    if (!student) {
      return res.status(403).json({ success: false, message: NOT_A_STUDENT_MESSAGE });
    }
    const targetStudentId = student.studentId;

    // Progress can only be saved for a recording the student can actually open
    const recording = await prisma.lectureMaterial.findFirst({
      where: { materialId, ...studentVisibleWhere(await accessibleBatchIds(targetStudentId), new Date()) },
      select: { materialId: true },
    });
    if (!recording) {
      return res.status(404).json({ success: false, message: "Recording not found" });
    }

    const progressRecord = await prisma.materialProgress.upsert({
      where: {
        studentId_materialId: {
          studentId: targetStudentId,
          materialId: materialId,
        },
      },
      update: {
        watchedSecs: Math.round(Number(watched_secs)),
        isCompleted: Boolean(is_completed),
      },
      create: {
        studentId: targetStudentId,
        materialId: materialId,
        watchedSecs: Math.round(Number(watched_secs)),
        isCompleted: Boolean(is_completed),
      },
    });

    return res.json({
      success: true,
      message: "Progress updated successfully",
      data: progressRecord,
    });
  } catch (error) {
    console.error("saveStudentRecordingProgress error:", error);
    return res.status(500).json({ success: false, message: "Failed to save watch progress" });
  }
}

module.exports = {
  getStudentRecordings,
  getStudentRecordingById,
  saveStudentRecordingProgress,
};
