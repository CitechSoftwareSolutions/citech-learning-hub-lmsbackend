const express = require("express");
const prisma = require("../config/db");

const router = express.Router();

/**
 * GET /api/health
 *
 * Whether the API can reach its database, answered in one request.
 *
 * Public and unauthenticated on purpose: sign-in itself needs the database, so
 * a check that required a token would be unusable in exactly the outage it
 * exists to diagnose. It reveals only up/down and a latency figure.
 */
router.get("/", async (req, res) => {
  const startedAt = Date.now();

  try {
    await prisma.$queryRaw`SELECT 1`;
    return res.status(200).json({
      success: true,
      status: "ok",
      database: { reachable: true, latencyMs: Date.now() - startedAt },
    });
  } catch (error) {
    // db.js has already retried and translated this; cause carries the original
    // driver failure. pg throws its connect timeout with no code at all, so
    // fall back to the message rather than reporting a useless "UNKNOWN".
    const cause = error.cause || error;
    const reason = cause.code || cause.message || "UNKNOWN";

    return res.status(503).json({
      success: false,
      status: "degraded",
      database: { reachable: false, latencyMs: Date.now() - startedAt, reason },
      message: error.message,
    });
  }
});

module.exports = router;
