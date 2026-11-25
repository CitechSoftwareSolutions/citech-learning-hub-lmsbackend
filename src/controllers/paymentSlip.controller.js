const slipService = require("../services/paymentSlip.service");

/** A header-safe ASCII filename; the real name goes in the RFC 5987 filename* form */
function contentDisposition(fileName) {
  const ascii = String(fileName).replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

class PaymentSlipController {
  /** POST /api/students/:id/payment-slips (multipart, field "slip") */
  async submit(req, res, next) {
    try {
      const data = await slipService.submitSlip({
        studentId: req.params.id,
        requestingUser: req.user,
        body: req.body,
        file: req.file,
      });

      return res.status(201).json({
        success: true,
        status: "success",
        message: "Slip uploaded. It will be marked as paid once an administrator approves it.",
        data,
      });
    } catch (error) {
      next(error);
    }
  }

  /** GET /api/students/:id/payment-slips */
  async listMine(req, res, next) {
    try {
      const data = await slipService.listStudentSlips({
        studentId: req.params.id,
        requestingUser: req.user,
      });

      return res.status(200).json({ success: true, status: "success", data });
    } catch (error) {
      next(error);
    }
  }

  /** GET /api/payment-slips (admin) */
  async list(req, res, next) {
    try {
      const { slips, pagination, counts } = await slipService.listSlips(req.query);

      return res.status(200).json({
        success: true,
        status: "success",
        data: slips,
        pagination,
        counts,
      });
    } catch (error) {
      next(error);
    }
  }

  /** GET /api/payment-slips/:slipId/file (admin, or the student who owns it) */
  async file(req, res, next) {
    try {
      const { buffer, mimeType, fileName } = await slipService.getSlipFile({
        slipId: req.params.slipId,
        requestingUser: req.user,
      });

      res.status(200);
      res.set({
        "Content-Type": mimeType,
        "Content-Length": String(buffer.length),
        "Content-Disposition": contentDisposition(fileName),
        // Slips are private: never cached, never sniffed into another type
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
      return res.end(buffer);
    } catch (error) {
      next(error);
    }
  }

  /** POST /api/payment-slips/:slipId/approve (admin) */
  async approve(req, res, next) {
    try {
      const { message, data, alreadyReviewed } = await slipService.approveSlip({
        slipId: req.params.slipId,
        requestingUser: req.user,
        note: req.body && req.body.note,
      });

      return res.status(200).json({ success: true, status: "success", message, data, alreadyReviewed });
    } catch (error) {
      next(error);
    }
  }

  /** POST /api/payment-slips/:slipId/reject (admin) */
  async reject(req, res, next) {
    try {
      const { message, data, alreadyReviewed } = await slipService.rejectSlip({
        slipId: req.params.slipId,
        requestingUser: req.user,
        reason: req.body && req.body.reason,
      });

      return res.status(200).json({ success: true, status: "success", message, data, alreadyReviewed });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new PaymentSlipController();
