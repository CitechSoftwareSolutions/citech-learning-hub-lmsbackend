const eventPassService = require("../services/eventPass.service");
const onlineExamService = require("../services/onlineExam.service");
const emailService = require("../services/email.service");

/**
 * Every handler here is the guest's own link: the token in the URL identifies their booking, so
 * there is no other login. A made-up and an unknown link both answer 404, so links cannot be
 * probed, and nothing is cached because the answers depend on the time and on an admin's switch.
 */
function withPass(fn) {
  return async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      const loaded = await eventPassService.loadPass(req.params.token);
      if (!loaded) return res.status(404).json({ success: false, message: "This link is not valid" });
      const data = await fn(loaded, req);
      return res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };
}

/**
 * GET /api/public/event-pass/:token
 * Who the link belongs to and the one session it opens, plus the online exam's state if it has one.
 */
const getPublicPass = withPass(async (loaded) => {
  eventPassService.recordVisit(loaded);
  const view = eventPassService.buildPublicView(loaded.kind, loaded.booking, loaded.event);
  const exam = await onlineExamService.describeForPass(loaded);
  return exam ? { ...view, exam } : view;
});

/** POST .../exam/start - start the exam, or carry on with one in progress */
const startExam = withPass((loaded) => onlineExamService.startExam(loaded));

/** POST .../exam/answer { questionId, selectedOptionId } - save one answer (null clears it) */
const saveAnswer = withPass((loaded, req) => onlineExamService.saveAnswer(loaded, req.body || {}));

/** POST .../exam/submit - hand the exam in and get the result; the result is also emailed */
const submitExam = withPass((loaded) =>
  onlineExamService.submitExam(loaded, undefined, undefined, {
    onSubmitted: ({ booking, event, result }) =>
      emailService.sendMockExamResult({
        to: booking.email,
        fullName: [booking.firstName, booking.lastName].filter(Boolean).join(" "),
        examTitle: event.title,
        score: result.score,
        totalMarks: result.totalMarks,
        percentage: result.percentage,
        passMarkPercent: result.passMarkPercent,
        passed: result.passed,
      }),
  })
);

/** GET .../exam/result - the result of a submitted exam, with the review if the exam allows it */
const getExamResult = withPass((loaded) => onlineExamService.getResult(loaded));

module.exports = { getPublicPass, startExam, saveAnswer, submitExam, getExamResult };
