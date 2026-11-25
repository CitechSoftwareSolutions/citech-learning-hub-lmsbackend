const prisma = require("../config/db");

/**
 * Find user by email with linked student/instructor profiles
 * @param {string} email
 * @returns {Promise<object|null>}
 */
async function findUserByEmailWithProfile(email) {
  return await prisma.user.findUnique({
    where: { email },
    include: {
      student: {
        select: {
          studentId: true,
          studentCode: true,
          dob: true,
          address: true,
        },
      },
      instructor: {
        select: {
          instructorId: true,
          bio: true,
          specialization: true,
        },
      },
    },
  });
}

/**
 * Find user by ID with linked student/instructor profiles
 * @param {number} userId
 * @returns {Promise<object|null>}
 */
async function findUserByIdWithProfile(userId) {
  return await prisma.user.findUnique({
    where: { userId },
    select: {
      userId: true,
      fullName: true,
      email: true,
      phone: true,
      role: true,
      profileImage: true,
      status: true,
      currentSessionId: true,
      createdAt: true,
      updatedAt: true,
      student: {
        select: {
          studentId: true,
          studentCode: true,
          dob: true,
          address: true,
        },
      },
      instructor: {
        select: {
          instructorId: true,
          bio: true,
          specialization: true,
        },
      },
    },
  });
}

/**
 * Update user password hash
 * @param {number} userId
 * @param {string} passwordHash
 * @returns {Promise<object>}
 */
async function updateUserPassword(userId, passwordHash) {
  return await prisma.user.update({
    where: { userId },
    data: { passwordHash },
  });
}

/**
 * Update user active session identifier
 * @param {number} userId
 * @param {string|null} sessionId
 * @returns {Promise<object>}
 */
async function updateUserActiveSession(userId, sessionId) {
  return await prisma.user.update({
    where: { userId },
    data: { currentSessionId: sessionId },
  });
}

/**
 * Get user active session identifier
 * @param {number} userId
 * @returns {Promise<string|null>}
 */
async function getUserActiveSession(userId) {
  const user = await prisma.user.findUnique({
    where: { userId },
    select: { currentSessionId: true },
  });
  return user?.currentSessionId || null;
}

module.exports = {
  findUserByEmailWithProfile,
  findUserByIdWithProfile,
  updateUserPassword,
  updateUserActiveSession,
  getUserActiveSession,
};
