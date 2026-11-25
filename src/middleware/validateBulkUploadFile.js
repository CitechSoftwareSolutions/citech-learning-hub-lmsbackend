const path = require("path");

const ALLOWED_EXTENSIONS = new Set([".xlsx", ".xls", ".csv"]);
const ALLOWED_MIMETYPES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "text/csv",
  "application/csv",
  "application/octet-stream",
]);

function validateBulkUploadFile(req, res, next) {
  if (!req.file) return res.status(422).json({ success: false, data: null, message: "A .xlsx, .xls, or .csv file is required" });
  const extension = path.extname(req.file.originalname).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(extension) || !ALLOWED_MIMETYPES.has(req.file.mimetype)) {
    return res.status(422).json({ success: false, data: null, message: "Only .xlsx, .xls, or .csv files are supported" });
  }
  return next();
}

module.exports = { validateBulkUploadFile };