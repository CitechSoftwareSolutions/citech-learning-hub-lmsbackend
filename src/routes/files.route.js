const express = require("express");
const storageService = require("../services/storage.service");

// Files kept on this server when Cloudflare R2 is not configured. Every link is signed and
// short-lived (made by storage.service.getSignedDownloadUrl after the caller checked access),
// exactly like an R2 presigned URL; there is no other way to reach a file.
const router = express.Router();

router.get("/*key", (req, res, next) => {
  try {
    const key = [].concat(req.params.key).join("/");
    const { filePath, disposition, name } = storageService.verifyLocalLink(key, req.query);
    res.set("Cache-Control", "private, max-age=60");
    if (name) res.set("Content-Disposition", `${disposition}; filename="${name}"`);
    // sendFile handles Range requests, so recordings can be streamed and seeked
    res.sendFile(filePath, { dotfiles: "deny" }, (err) => {
      if (err && !res.headersSent) next(err);
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
});

// Pieces of an uploaded recording, sent to a signed upload link
router.put("/*key", express.raw({ type: () => true, limit: "100mb" }), async (req, res) => {
  try {
    await storageService.saveLocalUpload([].concat(req.params.key).join("/"), req.query, req.body);
    res.status(200).end();
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
});

module.exports = router;
