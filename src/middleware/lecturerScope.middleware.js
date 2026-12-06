const prisma = require("../config/db");

/**
 * Lets lecturers (role INSTRUCTOR) use the admin materials and recordings routes, limited
 * to the batches they teach. Admins pass straight through. Every check runs after the
 * upload middleware, so multipart form fields are already in req.body.
 *
 * A lecturer teaches a batch when assigned to it directly, or to its whole course.
 */

async function taughtBatchIds(userId) {
  const instructor = await prisma.instructor.findUnique({ where: { userId }, select: { instructorId: true } });
  if (!instructor) return [];
  const assignments = await prisma.lecturerAssignment.findMany({
    where: { instructorId: instructor.instructorId },
    select: { batchId: true, courseId: true },
  });
  const direct = assignments.filter((a) => a.batchId).map((a) => a.batchId);
  const courseIds = assignments.filter((a) => !a.batchId).map((a) => a.courseId);
  const viaCourse = courseIds.length
    ? (await prisma.batch.findMany({ where: { courseId: { in: courseIds } }, select: { batchId: true } })).map((b) => b.batchId)
    : [];
  return [...new Set([...direct, ...viaCourse])];
}

const deny = (res, message = "You can only manage content of batches you teach") =>
  res.status(403).json({ success: false, status: "fail", message });

/** The batch ids a request names: batchId / batch_id / batchIds (array or JSON string) */
function requestedBatchIds(body = {}) {
  const ids = [];
  for (const key of ["batchId", "batch_id"]) {
    if (body[key] !== undefined && body[key] !== null && body[key] !== "") ids.push(Number(body[key]));
  }
  let list = body.batchIds;
  if (typeof list === "string" && list.trim()) {
    try {
      list = JSON.parse(list);
    } catch {
      list = list.split(",");
    }
  }
  if (Array.isArray(list)) ids.push(...list.map(Number));
  return ids;
}

/** For list routes: req.lecturerBatchIds holds the batches the lecturer may see */
function scopeList() {
  return async (req, res, next) => {
    if (req.user?.role !== "INSTRUCTOR") return next();
    try {
      req.lecturerBatchIds = await taughtBatchIds(req.user.userId);
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** For create/update: every batch the request names must be taught; create must name one */
function requireTaughtBodyBatches({ required = false } = {}) {
  return async (req, res, next) => {
    if (req.user?.role !== "INSTRUCTOR") return next();
    try {
      const ids = requestedBatchIds(req.body);
      if (required && ids.length === 0) return deny(res, "Choose one of your batches");
      if (ids.length === 0) return next();
      const taught = new Set(await taughtBatchIds(req.user.userId));
      if (ids.some((id) => !Number.isInteger(id) || !taught.has(id))) return deny(res);
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** For routes on one material/recording (:param): it must belong to a taught batch */
function requireTaughtMaterial(param) {
  return async (req, res, next) => {
    if (req.user?.role !== "INSTRUCTOR") return next();
    try {
      const id = Number(req.params[param]);
      if (!Number.isInteger(id) || id <= 0) return next();
      const material = await prisma.lectureMaterial.findUnique({ where: { materialId: id }, select: { batchId: true } });
      // Unknown ids fall through so the controller answers 404 as usual
      if (!material) return next();
      const taught = await taughtBatchIds(req.user.userId);
      if (!taught.includes(material.batchId)) {
        return res.status(404).json({ success: false, status: "fail", message: "Not found" });
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

module.exports = { taughtBatchIds, scopeList, requireTaughtBodyBatches, requireTaughtMaterial, requestedBatchIds };
