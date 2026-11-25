const express = require("express");
const multer = require("multer");
const { validateBulkUploadFile } = require("../middleware/validateBulkUploadFile");
const {
  uploadBulkQuestions,
  getBulkUploadItems,
  updateBulkUploadItem,
  excludeBulkUploadItem,
  publishBulkUpload,
  deleteBulkUpload,
  downloadBulkUploadTemplate,
} = require("../controllers/bulkQuestionUpload.controller");

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

router.get("/question-bank/bulk-upload-template", downloadBulkUploadTemplate);
router.post("/courses/:course_id/question-bank/bulk-upload", upload.single("file"), validateBulkUploadFile, uploadBulkQuestions);
router.get("/question-bulk-upload/:batch_id/items", getBulkUploadItems);
router.put("/question-bulk-upload/items/:item_id", updateBulkUploadItem);
router.put("/question-bulk-upload/items/:item_id/exclude", excludeBulkUploadItem);
router.post("/question-bulk-upload/:batch_id/publish", publishBulkUpload);
router.delete("/question-bulk-upload/:batch_id", deleteBulkUpload);

module.exports = router;
