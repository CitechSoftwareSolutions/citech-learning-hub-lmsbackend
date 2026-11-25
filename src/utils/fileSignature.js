/**
 * Identify a file by its leading bytes ("magic numbers").
 *
 * A browser-supplied filename or Content-Type is just a claim the uploader
 * controls, so uploads are judged by what the bytes actually are. Only the
 * formats accepted as payment slips are recognised; anything else is null.
 */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * @param {Buffer} buffer
 * @returns {{ mime: string, ext: string } | null}
 */
function detectSlipFileType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { mime: "image/png", ext: "png" };
  }

  // WEBP: "RIFF" .... "WEBP"
  if (buffer.toString("latin1", 0, 4) === "RIFF" && buffer.toString("latin1", 8, 12) === "WEBP") {
    return { mime: "image/webp", ext: "webp" };
  }

  // PDF: "%PDF-" within the first 1024 bytes (some generators prepend a few bytes)
  if (buffer.toString("latin1", 0, Math.min(buffer.length, 1024)).includes("%PDF-")) {
    return { mime: "application/pdf", ext: "pdf" };
  }

  return null;
}

module.exports = { detectSlipFileType };
