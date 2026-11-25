const adminService = require("../services/admin.service");

class AdminController {
  /**
   * GET /api/admin/dashboard
   * Returns comprehensive management, financial, and operational analytics for admin
   */
  async getAdminDashboard(req, res, next) {
    try {
      const data = await adminService.getAdminDashboard(req.query);
      return res.status(200).json({
        success: true,
        message: "Admin dashboard data retrieved successfully",
        data
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new AdminController();
