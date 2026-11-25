const studentSettingsService = require("../services/student-settings.service");

class StudentSettingsController {
  /**
   * GET /api/students/settings/profile
   */
  async getProfile(req, res, next) {
    try {
      const data = await studentSettingsService.getStudentProfile(req.user.userId);
      return res.status(200).json({
        success: true,
        message: "Student profile retrieved successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PATCH /api/students/settings/profile
   */
  async updateProfile(req, res, next) {
    try {
      const data = await studentSettingsService.updateStudentProfile(req.user.userId, req.body);
      return res.status(200).json({
        success: true,
        message: "Profile updated successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/students/settings/profile/photo
   */
  async uploadProfilePhoto(req, res, next) {
    try {
      const data = await studentSettingsService.uploadStudentAvatar(req.user.userId, req.file);
      return res.status(200).json({
        success: true,
        message: "Profile photo uploaded successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * DELETE /api/students/settings/profile/photo
   */
  async removeProfilePhoto(req, res, next) {
    try {
      const data = await studentSettingsService.removeStudentAvatar(req.user.userId);
      return res.status(200).json({
        success: true,
        message: data.message,
        data: data.user,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PATCH /api/students/settings/security/password
   */
  async changePassword(req, res, next) {
    try {
      const result = await studentSettingsService.changeStudentPassword(req.user.userId, req.body);
      return res.status(200).json({
        success: true,
        message: result.message,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PATCH /api/students/settings/security/email
   */
  async changeEmail(req, res, next) {
    try {
      const result = await studentSettingsService.changeStudentEmail(req.user.userId, req.body);
      return res.status(200).json({
        success: true,
        message: result.message,
        data: result.user,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/students/settings/security/sessions
   */
  async getSessionInfo(req, res, next) {
    try {
      const data = await studentSettingsService.getStudentSessionInfo(req, req.user);
      return res.status(200).json({
        success: true,
        message: "Session info retrieved successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/students/settings/preferences
   */
  async getPreferences(req, res, next) {
    try {
      const data = await studentSettingsService.getStudentPreferences(req.user.userId);
      return res.status(200).json({
        success: true,
        message: "Student preferences retrieved successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PATCH /api/students/settings/preferences
   */
  async savePreferences(req, res, next) {
    try {
      const data = await studentSettingsService.saveStudentPreferences(req.user.userId, req.body);
      return res.status(200).json({
        success: true,
        message: "Student preferences saved successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/students/settings/export-data
   */
  async exportData(req, res, next) {
    try {
      const data = await studentSettingsService.exportStudentData(req.user.userId);
      return res.status(200).json({
        success: true,
        message: "Student data exported successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new StudentSettingsController();
