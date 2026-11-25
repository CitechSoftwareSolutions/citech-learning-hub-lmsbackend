const bcrypt = require("bcryptjs");
const websiteAccountRepository = require("../repositories/websiteAccount.repository");
const { BadRequestError, NotFoundError, ConflictError, AppError } = require("../utils/errors");

/**
 * Accounts of the public website (citech.example): email + password and
 * Google sign-in, free-preview video views and pre-LMS paid registrations.
 * Only the website's server calls these (WEBSITE_API_KEY); it handles the
 * session itself and passes the signed-in account's id.
 */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 6;
const BCRYPT_SALT_ROUNDS = 10;
const PROVIDERS = new Set(["google"]);

function text(value, { label, required = false, max = 200 }) {
  if (value === undefined || value === null || String(value).trim() === "") {
    if (required) throw new BadRequestError(`${label} is required`);
    return null;
  }
  const result = String(value).trim();
  if (result.length > max) throw new BadRequestError(`${label} must be at most ${max} characters`);
  return result;
}

function parseEmail(value) {
  const email = text(value, { label: "Email", required: true }).toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new BadRequestError("Enter a valid email address");
  return email;
}

function parseId(value) {
  const id = text(value, { label: "User id", required: true, max: 100 });
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new NotFoundError("Account not found");
  return id;
}

/** What the website may know about an account: never the password hash */
function toPublic(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    image: user.image,
    hasPassword: Boolean(user.passwordHash),
    createdAt: user.createdAt,
  };
}

async function findOrThrow(id) {
  const user = await websiteAccountRepository.findUserById(parseId(id));
  if (!user) throw new NotFoundError("Account not found");
  return user;
}

async function register(body = {}) {
  const name = text(body.name, { label: "Name", required: true, max: 100 });
  const email = parseEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new BadRequestError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (await websiteAccountRepository.findUserByEmail(email)) {
    throw new ConflictError("An account with this email already exists");
  }
  const user = await websiteAccountRepository.createUser({
    name,
    email,
    passwordHash: await bcrypt.hash(password, BCRYPT_SALT_ROUNDS),
  });
  return toPublic(user);
}

/** Email + password sign-in. Any mismatch is the same 401, so accounts cannot be probed. */
async function login(body = {}) {
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const user = email ? await websiteAccountRepository.findUserByEmail(email) : null;
  const valid = Boolean(user?.passwordHash) && (await bcrypt.compare(password, user.passwordHash));
  if (!valid) throw new AppError("Invalid email or password", 401);
  return toPublic(user);
}

/** Google (or another provider) sign-in: the account for that login, created on first use */
async function signInWithProvider(body = {}) {
  const provider = text(body.provider, { label: "Provider", required: true, max: 50 }).toLowerCase();
  if (!PROVIDERS.has(provider)) throw new BadRequestError("Unsupported sign-in provider");
  const providerAccountId = text(body.providerAccountId, { label: "providerAccountId", required: true, max: 200 });
  const email = parseEmail(body.email);
  const { user, created } = await websiteAccountRepository.upsertProviderUser({
    provider,
    providerAccountId,
    email,
    name: text(body.name, { label: "Name", max: 100 }),
    image: text(body.image, { label: "Image", max: 500 }),
    emailVerified: body.emailVerified === true,
  });
  return { user: toPublic(user), created };
}

async function getUser(id) {
  return toPublic(await findOrThrow(id));
}

async function updateProfile(id, body = {}) {
  const user = await findOrThrow(id);
  const name = text(body.name, { label: "Name", required: true, max: 100 });
  return toPublic(await websiteAccountRepository.updateUser(user.id, { name }));
}

async function changePassword(id, body = {}) {
  const user = await findOrThrow(id);
  const { currentPassword, newPassword } = body;
  if (typeof newPassword !== "string" || newPassword.length < MIN_PASSWORD_LENGTH) {
    throw new BadRequestError(`Current and new password (min ${MIN_PASSWORD_LENGTH} chars) are required`);
  }
  if (!user.passwordHash) {
    throw new BadRequestError("This account doesn't use a password (Google sign-in)");
  }
  if (typeof currentPassword !== "string" || !(await bcrypt.compare(currentPassword, user.passwordHash))) {
    throw new AppError("Current password is incorrect", 401);
  }
  await websiteAccountRepository.updateUser(user.id, {
    passwordHash: await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS),
  });
  return { success: true };
}

async function listVideoViews(id, query = {}) {
  const user = await findOrThrow(id);
  const courseId = text(query.courseId, { label: "courseId", max: 200 });
  return websiteAccountRepository.listVideoViews(user.id, courseId);
}

/** Record a preview video as watched; the website decides which videos are previews */
async function recordVideoView(id, body = {}) {
  const user = await findOrThrow(id);
  const courseId = text(body.courseId, { label: "courseId", required: true, max: 200 });
  const videoId = text(body.videoId, { label: "videoId", required: true, max: 200 });
  await websiteAccountRepository.recordVideoView(user.id, courseId, videoId);
  return websiteAccountRepository.listVideoViews(user.id, courseId);
}

async function listLegacyRegistrations(id, query = {}) {
  const user = await findOrThrow(id);
  const status = query.status ? String(query.status).toLowerCase() : undefined;
  const rows = await websiteAccountRepository.listLegacyRegistrations(user.id, status);
  return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
}

module.exports = {
  register,
  login,
  signInWithProvider,
  getUser,
  updateProfile,
  changePassword,
  listVideoViews,
  recordVideoView,
  listLegacyRegistrations,
};
