const crypto = require("crypto");
const { JWT_ACCESS_SECRET, JWT_REFRESH_SECRET } = require("../config/env");

const ACCESS_TOKEN_EXPIRY = 900; // 15 minutes
const REFRESH_TOKEN_EXPIRY = 604800; // 7 days

/**
 * Verify HMAC-SHA256 JWT token using Node crypto
 * @param {string} token
 * @param {string} secret
 * @returns {object|null}
 */
function verifyToken(token, secret = JWT_ACCESS_SECRET) {
  try {
    if (!secret) return null;
    if (!token || typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;

    const [headerB64, payloadB64, signature] = parts;
    const expectedSignature = crypto
      .createHmac("sha256", secret)
      .update(`${headerB64}.${payloadB64}`)
      .digest("base64url");

    if (
      signature.length !== expectedSignature.length ||
      !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature))
    ) {
      return null;
    }

    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));

    // Expiration check
    if (payload.exp && Date.now() >= payload.exp * 1000) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

/**
 * Verify refresh token specifically using refresh secret
 * @param {string} token
 * @returns {object|null}
 */
function verifyRefreshToken(token) {
  return verifyToken(token, JWT_REFRESH_SECRET || JWT_ACCESS_SECRET);
}

/**
 * Create HMAC-SHA256 JWT token helper
 * @param {object} payload
 * @param {string} secret
 * @param {number} expiresInSeconds
 * @returns {string}
 */
function createToken(payload, secret = JWT_ACCESS_SECRET, expiresInSeconds = ACCESS_TOKEN_EXPIRY) {
  if (!secret) {
    throw new Error("JWT secret is required to create tokens.");
  }
  const header = { alg: "HS256", typ: "JWT" };

  const headerB64 = Buffer.from(JSON.stringify(header)).toString("base64url");

  const fullPayload = {
    ...payload,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
  };
  const payloadB64 = Buffer.from(JSON.stringify(fullPayload)).toString("base64url");

  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest("base64url");

  return `${headerB64}.${payloadB64}.${signature}`;
}

/**
 * Generate standard access and refresh token pair for a user
 * @param {object} user
 * @param {string|null} [sessionId=null]
 * @returns {{accessToken: string, refreshToken: string, sessionId: string|null}}
 */
function generateTokenPair(user, sessionId = null) {
  const effectiveSessionId = sessionId || user.currentSessionId || null;
  const tokenPayload = {
    userId: user.userId,
    email: user.email,
    role: user.role,
    studentId: user.student?.studentId || null,
    instructorId: user.instructor?.instructorId || null,
    sessionId: effectiveSessionId,
  };

  const accessToken = createToken(tokenPayload, JWT_ACCESS_SECRET, ACCESS_TOKEN_EXPIRY);
  const refreshToken = createToken(
    { userId: user.userId, sessionId: effectiveSessionId },
    JWT_REFRESH_SECRET || JWT_ACCESS_SECRET,
    REFRESH_TOKEN_EXPIRY
  );

  return { accessToken, refreshToken, sessionId: effectiveSessionId };
}

/**
 * Express middleware to authenticate Bearer token
 */
function authenticateToken(req, res, next) {
  const authHeader = req.headers["authorization"] || req.headers["Authorization"] || (req.get && req.get("authorization"));
  if (!authHeader) {
    return res.status(401).json({
      success: false,
      status: "fail",
      message: "Access token is required",
    });
  }

  const parts = authHeader.split(" ");
  if (parts.length !== 2 || parts[0].toLowerCase() !== "bearer") {
    return res.status(401).json({
      success: false,
      status: "fail",
      message: "Invalid authorization header format. Expected 'Bearer <token>'",
    });
  }

  const token = parts[1];
  const decoded = verifyToken(token);

  if (!decoded) {
    return res.status(401).json({
      success: false,
      status: "fail",
      message: "Invalid or expired token",
    });
  }

  req.user = decoded;
  next();
}

/**
 * Optional Express middleware for verifying JWT access token if present
 * Does not reject requests without tokens.
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @param {import("express").NextFunction} next
 */
function optionalAuthenticateToken(req, res, next) {
  const authHeader = req.headers["authorization"];
  if (authHeader && typeof authHeader === "string") {
    const parts = authHeader.split(" ");
    if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
      const decoded = verifyToken(parts[1]);
      if (decoded) {
        req.user = decoded;
      }
    }
  }
  next();
}

/**
 * Express middleware for Role-Based Access Control (RBAC)
 * @param  {...string} allowedRoles
 */
function authorizeRoles(...allowedRoles) {
  const normalizedAllowed = allowedRoles.map((role) => String(role).toUpperCase());

  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        status: "fail",
        message: "Authentication required",
      });
    }

    const userRole = typeof req.user.role === "string" ? req.user.role.toUpperCase() : "";

    if (!normalizedAllowed.includes(userRole)) {
      return res.status(403).json({
        success: false,
        status: "fail",
        message: "Access denied: insufficient permissions",
      });
    }

    next();
  };
}

/**
 * Resource-level authorization: Allows ADMIN or the specific owner STUDENT
 * @param {string} [idParamKey="id"] Name of route parameter representing student ID
 */
function requireSelfOrAdmin(idParamKey = "id") {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        status: "fail",
        message: "Authentication required",
      });
    }

    // Administrators have universal access
    if (req.user.role === "ADMIN") {
      return next();
    }

    const targetId = parseInt(req.params[idParamKey], 10);

    // If requesting user is a student, verify student ID ownership
    if (
      req.user.role === "STUDENT" &&
      req.user.studentId &&
      !isNaN(targetId) &&
      req.user.studentId === targetId
    ) {
      return next();
    }

    return res.status(403).json({
      success: false,
      status: "fail",
      message: "Access denied: insufficient permissions to access this resource",
    });
  };
}

module.exports = {
  authenticateToken,
  optionalAuthenticateToken,
  authenticate: authenticateToken,
  authorizeRoles,
  authorize: authorizeRoles,
  requireAdmin: authorizeRoles("ADMIN"),
  requireStudent: authorizeRoles("STUDENT"),
  requireInstructor: authorizeRoles("INSTRUCTOR"),
  requireAdminOrInstructor: authorizeRoles("ADMIN", "INSTRUCTOR"),
  requireSelfOrAdmin,
  verifyToken,
  verifyRefreshToken,
  createToken,
  generateTokenPair,
  ACCESS_TOKEN_EXPIRY,
  REFRESH_TOKEN_EXPIRY,
};
