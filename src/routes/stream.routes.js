const express = require("express");
const { authenticateToken } = require("../middleware/auth.middleware");
const recordingStream = require("../services/recordingStream.service");

// Protected recording playback. Both routes need the viewer's token in the Authorization
// header (the player adds it), so a copied link on its own opens nothing.
const router = express.Router();

const fail = (res, err) => {
  if (!err.statusCode) console.error("[stream]", err);
  res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : "Playback failed" });
};

router.get("/:materialId/playlist.m3u8", authenticateToken, async (req, res) => {
  try {
    const playlist = await recordingStream.playlistFor(req.user, req.params.materialId);
    res.set({ "Content-Type": "application/vnd.apple.mpegurl", "Cache-Control": "no-store, private" });
    res.send(playlist);
  } catch (err) {
    fail(res, err);
  }
});

router.get("/:materialId/key", authenticateToken, async (req, res) => {
  try {
    const key = await recordingStream.keyFor(req.user, req.params.materialId);
    res.set({ "Content-Type": "application/octet-stream", "Cache-Control": "no-store, private" });
    res.send(key);
  } catch (err) {
    fail(res, err);
  }
});

module.exports = router;
