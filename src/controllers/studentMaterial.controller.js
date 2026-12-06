const studentMaterialService = require("../services/studentMaterial.service");

/**
 * Translate a thrown service error into a response.
 * @param {Error & {statusCode?: number}} error
 * @param {import("express").Response} res
 * @param {string} context
 */
function respondWithError(error, res, context) {
  if (error.statusCode) {
    return res.status(error.statusCode).json({
      success: false,
      message: error.message,
    });
  }

  console.error(`Error ${context}:`, error);
  return res.status(500).json({
    success: false,
    message: "Internal server error",
  });
}

/**
 * GET /api/students/materials
 * Course materials the signed-in student may open.
 */
async function listMaterials(req, res) {
  try {
    const { materials, courses, weeks, pagination } =
      await studentMaterialService.listMaterials(req);

    return res.status(200).json({
      success: true,
      message: "Materials retrieved successfully",
      data: materials,
      courses,
      weeks,
      pagination,
    });
  } catch (error) {
    return respondWithError(error, res, "retrieving student materials");
  }
}

/**
 * GET /api/students/materials/:materialId
 */
async function getMaterial(req, res) {
  try {
    const material = await studentMaterialService.getMaterial(req);

    return res.status(200).json({
      success: true,
      message: "Material retrieved successfully",
      data: material,
    });
  } catch (error) {
    return respondWithError(error, res, "retrieving student material");
  }
}

/**
 * GET /api/students/materials/:materialId/download
 * Redirects to a short-lived URL once every access rule has passed.
 *
 * With ?redirect=false the same URL is returned as JSON instead.
 *
 * The redirect is unusable from a browser on its own: this route requires a
 * Bearer token, and a plain link or window.open cannot set that header, so the
 * navigation arrives unauthenticated and is refused. The caller therefore has
 * to request the URL over an authenticated fetch and navigate to it separately.
 * Fetching the file itself is not an option: R2 serves it without any CORS
 * header, so the browser would block reading the response.
 *
 * The redirect form is left exactly as it was for any existing caller that
 * can set the header, such as a server-side or scripted download.
 */
async function downloadMaterial(req, res) {
  try {
    const url = await studentMaterialService.getDownloadUrl(req);

    if (String(req.query.redirect) === "false") {
      return res.status(200).json({ success: true, data: { url } });
    }

    return res.redirect(302, url);
  } catch (error) {
    return respondWithError(error, res, "downloading student material");
  }
}

/**
 * GET /api/students/materials/:materialId/view
 * The file for the LMS viewer. Not a download: no attachment header and no caching.
 */
async function viewMaterial(req, res) {
  try {
    const { buffer, mimeType } = await studentMaterialService.getViewFile(req);
    res.set({
      "Content-Type": mimeType,
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
    return res.send(buffer);
  } catch (error) {
    return respondWithError(error, res, "viewing student material");
  }
}

/**
 * POST /api/students/materials/:materialId/opened
 * Records that the student opened the material.
 */
async function markOpened(req, res) {
  try {
    await studentMaterialService.markOpened(req);

    return res.status(200).json({
      success: true,
      message: "Material marked as opened",
    });
  } catch (error) {
    return respondWithError(error, res, "marking material as opened");
  }
}

module.exports = {
  listMaterials,
  getMaterial,
  downloadMaterial,
  viewMaterial,
  markOpened,
};
