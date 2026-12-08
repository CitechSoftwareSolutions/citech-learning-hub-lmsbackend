const settingsService = require("../services/settings.service");

class SettingsController {
  /**
   * GET /api/admin/settings/profile
   */
  async getProfile(req, res, next) {
    try {
      const data = await settingsService.getProfile(req.user.userId);
      return res.status(200).json({
        success: true,
        message: "Profile retrieved successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PATCH /api/admin/settings/profile
   */
  async updateProfile(req, res, next) {
    try {
      const data = await settingsService.updateProfile(req.user.userId, req.body);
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
   * POST /api/admin/settings/profile/photo
   */
  async uploadProfilePhoto(req, res, next) {
    try {
      const data = await settingsService.uploadProfilePhoto(req.user.userId, req.file);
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
   * DELETE /api/admin/settings/profile/photo
   */
  async removeProfilePhoto(req, res, next) {
    try {
      const data = await settingsService.removeProfilePhoto(req.user.userId);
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
   * PATCH /api/admin/settings/security/password
   */
  async changePassword(req, res, next) {
    try {
      const result = await settingsService.changePassword(req.user.userId, req.body);
      return res.status(200).json({
        success: true,
        message: result.message,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PATCH /api/admin/settings/security/email
   */
  async changeEmail(req, res, next) {
    try {
      const result = await settingsService.changeEmail(req.user.userId, req.body);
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
   * GET /api/admin/settings/security/sessions
   */
  async getSessionInfo(req, res, next) {
    try {
      const data = await settingsService.getSessionInfo(req, req.user);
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
   * GET /api/admin/settings/preferences
   */
  async getUserPreferences(req, res, next) {
    try {
      const data = await settingsService.getUserPreferences(req.user.userId);
      return res.status(200).json({
        success: true,
        message: "User preferences retrieved successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PATCH /api/admin/settings/preferences
   */
  async saveUserPreferences(req, res, next) {
    try {
      const data = await settingsService.saveUserPreferences(req.user.userId, req.body);
      return res.status(200).json({
        success: true,
        message: "Preferences updated successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/admin/settings/system
   */
  async getSystemSettings(req, res, next) {
    try {
      const data = await settingsService.getSystemSettings();
      return res.status(200).json({
        success: true,
        message: "System settings retrieved successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PATCH /api/admin/settings/system
   */
  async saveSystemSettings(req, res, next) {
    try {
      const data = await settingsService.saveSystemSettings(req.body, req.user.userId);
      return res.status(200).json({
        success: true,
        message: "System settings saved successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/admin/settings/system/logo
   */
  async uploadLmsLogo(req, res, next) {
    try {
      const data = await settingsService.uploadLmsLogo(req.file, req.user.userId);
      return res.status(200).json({
        success: true,
        message: "LMS Logo uploaded successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/auth/branding
   * Public & student branding details (logo, title, tagline)
   */
  async getPublicBranding(req, res, next) {
    try {
      const settings = await settingsService.getSystemSettings();
      return res.status(200).json({
        success: true,
        message: "Branding retrieved successfully",
        data: {
          logoUrl: settings.branding?.logoUrl || null,
          portalTitle: settings.branding?.portalTitle || "CITECH LMS",
          loginTagline: settings.branding?.loginTagline || "CITECH Learning Hub",
          lmsName: settings.general?.lmsName || "CITECH LMS",
          primaryAccent: settings.branding?.primaryAccent || "blue",
        },
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new SettingsController();
