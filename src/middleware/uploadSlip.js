const multer = require("multer");
const { maxSlipBytes } = require("../config/paymentConstants");

/**
 * Accept ONE bank slip in the "slip" form field, held in memory (it is
 * validated by its bytes and then handed to private storage).
 * Upload problems become JSON errors like the rest of the API.
 */
function handleSlipUpload(req, res, next) {
  const upload = multer({
    storage: multer.memoryStorage(),
    // Read on every request so MAX_SLIP_SIZE_MB can be changed without code edits
    limits: { fileSize: maxSlipBytes(), files: 1, fields: 8 },
  }).single("slip");

  upload(req, res, (err) => {
    if (!err) return next();

    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({
          success: false,
          status: "fail",
          message: `The slip is too large. The limit is ${maxSlipBytes() / (1024 * 1024)}MB`,
        });
      }
      if (err.code === "LIMIT_UNEXPECTED_FILE") {
        return res.status(400).json({
          success: false,
          status: "fail",
          message: "Send exactly one file, in the 'slip' field",
        });
      }
      return res.status(400).json({ success: false, status: "fail", message: `Upload error: ${err.message}` });
    }

    return res.status(400).json({ success: false, status: "fail", message: err.message });
  });
}

module.exports = { handleSlipUpload };
