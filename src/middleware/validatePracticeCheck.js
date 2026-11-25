function validatePracticeCheck(req, res, next) {
    const errors = [];
    const studentId = Number(req.body.student_id);

    if (!Number.isInteger(studentId) || studentId < 1) {
        errors.push({ field: "student_id", message: "A valid student_id is required" });
    }

    if (req.body.selected_option_id !== undefined &&
        (!Number.isInteger(Number(req.body.selected_option_id)) || Number(req.body.selected_option_id) < 1)) {
        errors.push({ field: "selected_option_id", message: "selected_option_id must be a positive integer" });
    }

    if (errors.length > 0) {
        return res.status(422).json({
            success: false,
            data: null,
            message: "Validation failed",
            errors,
        });
    }

    next();
}

module.exports = { validatePracticeCheck };