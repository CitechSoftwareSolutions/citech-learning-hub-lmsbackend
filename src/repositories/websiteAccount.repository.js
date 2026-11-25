const prisma = require("../config/db");

const publicUser = {
  id: true,
  name: true,
  email: true,
  image: true,
  passwordHash: true,
  createdAt: true,
};

async function findUserById(id) {
  return prisma.websiteUser.findUnique({ where: { id }, select: publicUser });
}

async function findUserByEmail(email) {
  return prisma.websiteUser.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: publicUser,
  });
}

async function createUser(data) {
  return prisma.websiteUser.create({ data, select: publicUser });
}

async function updateUser(id, data) {
  return prisma.websiteUser.update({ where: { id }, data, select: publicUser });
}

/**
 * The website account behind a provider login (e.g. Google). An existing
 * account with the same verified email is linked rather than duplicated.
 * @returns {Promise<{user: object, created: boolean}>}
 */
async function upsertProviderUser({ provider, providerAccountId, email, name, image, emailVerified }) {
  return prisma.$transaction(async (tx) => {
    const account = await tx.websiteAccount.findUnique({
      where: { provider_providerAccountId: { provider, providerAccountId } },
      select: { user: { select: publicUser } },
    });
    if (account) return { user: account.user, created: false };

    let user = await tx.websiteUser.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: publicUser,
    });
    let created = false;
    if (!user) {
      user = await tx.websiteUser.create({
        data: { email, name, image, emailVerified: emailVerified ? new Date() : null },
        select: publicUser,
      });
      created = true;
    }
    await tx.websiteAccount.create({ data: { userId: user.id, provider, providerAccountId } });
    return { user, created };
  });
}

async function listVideoViews(userId, courseId) {
  return prisma.websiteVideoView.findMany({
    where: { userId, ...(courseId ? { courseId } : {}) },
    orderBy: { viewedAt: "asc" },
    select: { courseId: true, videoId: true, viewedAt: true },
  });
}

async function recordVideoView(userId, courseId, videoId) {
  return prisma.websiteVideoView.upsert({
    where: { userId_courseId_videoId: { userId, courseId, videoId } },
    update: {},
    create: { userId, courseId, videoId },
  });
}

async function listLegacyRegistrations(userId, status) {
  return prisma.websiteLegacyRegistration.findMany({
    where: { userId, ...(status ? { status } : {}) },
    orderBy: { paidAt: "desc" },
    select: { id: true, course: true, courseId: true, amount: true, status: true, paidAt: true, createdAt: true },
  });
}

module.exports = {
  findUserById,
  findUserByEmail,
  createUser,
  updateUser,
  upsertProviderUser,
  listVideoViews,
  recordVideoView,
  listLegacyRegistrations,
};
