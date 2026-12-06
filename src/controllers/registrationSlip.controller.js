const slipService = require("../services/registrationSlip.service");
const bankTransfer = require("../services/bankTransfer.service");

const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    res.status(status).json({ success: true, data: await fn(req) });
  } catch (error) {
    next(error);
  }
};

function contentDisposition(fileName) {
  const ascii = String(fileName).replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

module.exports = {
  /** GET /api/public/bank-details - where to pay by bank transfer */
  bankDetails: handle(() => bankTransfer.getBankDetails()),
  /** POST /api/public/course-registrations/:reference/slip (multipart "slip", optional "note") */
  uploadForRegistration: handle((req) => slipService.uploadForRegistration(req.params.reference, req.file, req.body), 201),
  /** POST /api/public/workshop-bookings/:reference/slip */
  uploadForWorkshopBooking: handle((req) => slipService.uploadForWorkshopBooking(req.params.reference, req.file, req.body), 201),
  /** POST /api/student-workshops/bookings/:reference/slip - an LMS student's own booking */
  uploadForStudentWorkshopBooking: handle(
    (req) => slipService.uploadForWorkshopBooking(req.params.reference, req.file, req.body, { studentId: req.user.studentId }),
    201
  ),
  /** Admin review */
  list: handle((req) => slipService.listForAdmin(req.query)),
  approve: handle((req) => slipService.approve(req.params.slipId, req.user.userId)),
  reject: handle((req) => slipService.reject(req.params.slipId, req.user.userId, req.body)),
  async file(req, res, next) {
    try {
      const { buffer, mimeType, fileName } = await slipService.getFile(req.params.slipId);
      res.set({
        "Content-Type": mimeType,
        "Content-Disposition": contentDisposition(fileName),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.send(buffer);
    } catch (error) {
      next(error);
    }
  },
};
