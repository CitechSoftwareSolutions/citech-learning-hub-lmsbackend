const prisma = require("../config/db");

/**
 * GET /api/batches
 * List active batches
 */
async function listBatches(req, res) {
  try {
    const batches = await prisma.batch.findMany({
      orderBy: { batchId: "asc" },
      select: {
        batchId: true,
        courseId: true,
        batchName: true,
        startDate: true,
        endDate: true,
        status: true,
      },
    });

    return res.json({
      success: true,
      data: batches.map((b) => ({
        batch_id: b.batchId,
        course_id: b.courseId,
        batch_name: b.batchName,
        start_date: b.startDate,
        end_date: b.endDate,
        status: b.status,
      })),
    });
  } catch (error) {
    console.error("listBatches error:", error);
    return res.status(500).json({ success: false, data: null, message: "Failed to fetch batches" });
  }
}

module.exports = { listBatches };
