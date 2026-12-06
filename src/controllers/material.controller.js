const materialService = require("../services/material.service");

/**
 * Controller to handle material upload and creation (LMS-MAT-02)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function createMaterial(req, res, next) {
  try {
    const uploaderId = req.user && req.user.userId;

    const material = await materialService.createMaterial(
      req.body,
      req.file,
      uploaderId
    );

    return res.status(201).json({
      success: true,
      message: "Material saved successfully",
      data: material,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({
        success: false,
        message: "File size exceeds allowed limit",
      });
    }

    if (error.code === "P2003") {
      return res.status(404).json({
        success: false,
        message: "Referenced module, batch, or user not found",
      });
    }

    console.error("Error creating material:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle retrieving list of materials with filters (LMS-MAT-03)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function getMaterials(req, res, next) {
  try {
    const { materials, pagination } = await materialService.getMaterials(req.query, { batchIds: req.lecturerBatchIds });

    return res.status(200).json({
      success: true,
      message: "Materials retrieved successfully",
      data: materials,
      pagination,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error retrieving materials:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle retrieving a single material by ID (LMS-MAT-03)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function getMaterialById(req, res, next) {
  try {
    const material = await materialService.getMaterialById(req.params.materialId);

    return res.status(200).json({
      success: true,
      message: "Material retrieved successfully",
      data: material,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error retrieving material details:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle downloading a material file/URL (LMS-MAT-03)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function downloadMaterial(req, res, next) {
  try {
    const material = await materialService.getMaterialForDownload(
      req.params.materialId,
      req.user
    );

    // The R2 bucket is private, so managed objects are handed out as a
    // short-lived presigned URL. External links redirect to themselves.
    const targetUrl = await materialService.resolveDownloadUrl(material);

    return res.redirect(302, targetUrl);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Error downloading material:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle updating a material record (LMS-MAT-04)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function updateMaterial(req, res, next) {
  try {
    const updatedMaterial = await materialService.updateMaterial(
      req.params.materialId,
      req.body,
      req.file
    );

    return res.status(200).json({
      success: true,
      message: "Material updated successfully",
      data: updatedMaterial,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({
        success: false,
        message: "File size exceeds allowed limit",
      });
    }

    if (error.code === "P2003") {
      return res.status(404).json({
        success: false,
        message: "Referenced module, batch, or user not found",
      });
    }

    if (error.code === "P2025") {
      return res.status(404).json({
        success: false,
        message: "Material not found",
      });
    }

    console.error("Error updating material:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle deleting a material record (LMS-MAT-05)
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function deleteMaterial(req, res, next) {
  try {
    const deletedMaterial = await materialService.deleteMaterial(req.params.materialId);

    return res.status(200).json({
      success: true,
      message: "Material deleted successfully",
      data: deletedMaterial,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    if (error.code === "P2025") {
      return res.status(404).json({
        success: false,
        message: "Material not found",
      });
    }

    console.error("Error deleting material:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

/**
 * Controller to handle bulk material creation / upload
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
async function createMaterialsBulk(req, res, next) {
  try {
    const uploaderId = req.user && req.user.userId;
    const files = req.files || (req.file ? [req.file] : []);

    const materials = await materialService.createMaterialsBulk(
      req.body,
      files,
      uploaderId
    );

    return res.status(201).json({
      success: true,
      message: `${materials.length} material(s) saved successfully`,
      data: materials,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({
        success: false,
        message: "File size exceeds allowed limit",
      });
    }

    if (error.code === "P2003") {
      return res.status(404).json({
        success: false,
        message: "Referenced module, batch, or user not found",
      });
    }

    console.error("Error creating materials in bulk:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

module.exports = {
  createMaterial,
  createMaterialsBulk,
  getMaterials,
  getMaterialById,
  downloadMaterial,
  updateMaterial,
  deleteMaterial,
};
