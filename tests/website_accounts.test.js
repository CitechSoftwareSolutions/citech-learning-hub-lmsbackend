/**
 * STRICT IN-MEMORY UNIT TEST SUITE
 * Public website accounts: sign-up, sign-in, Google sign-in, profile, password,
 * preview-video views and pre-LMS registrations.
 *
 * This suite runs 100% IN-MEMORY.
 * ZERO connection to DATABASE_URL / PostgreSQL / Neon.
 */

const assert = require("assert");
const bcrypt = require("bcryptjs");

const dbModulePath = require.resolve("../src/config/db");
require.cache[dbModulePath] = { id: dbModulePath, filename: dbModulePath, loaded: true, exports: {} };

const repo = require("../src/repositories/websiteAccount.repository");
const service = require("../src/services/websiteAccount.service");
const original = { ...repo };

let passed = 0;
let failed = 0;

async function test(name, fn) {
  Object.assign(repo, original);
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed++;
    console.log(`  ❌ ${name}\n     ${error.message}`);
  }
}

async function expectStatus(promise, statusCode, messagePart) {
  let caught = null;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `expected an error with status ${statusCode}`);
  assert.strictEqual(caught.statusCode, statusCode, `status: ${caught.message}`);
  if (messagePart) assert.ok(caught.message.includes(messagePart), `message: ${caught.message}`);
}

const HASH = bcrypt.hashSync("password123", 4);
const user = (overrides = {}) => ({
  id: "cl_user",
  name: "Pat",
  email: "pat@example.com",
  image: null,
  passwordHash: HASH,
  createdAt: new Date(),
  ...overrides,
});

async function run() {
  console.log("\n" + "=".repeat(80));
  console.log("WEBSITE ACCOUNT TESTS");
  console.log("=".repeat(80));

  await test("register validates, rejects duplicates and never returns the hash", async () => {
    await expectStatus(service.register({ name: "", email: "a@b.co", password: "secret12" }), 400, "Name");
    await expectStatus(service.register({ name: "A", email: "bad", password: "secret12" }), 400, "email");
    await expectStatus(service.register({ name: "A", email: "a@b.co", password: "123" }), 400, "at least 6");
    repo.findUserByEmail = async () => user();
    await expectStatus(service.register({ name: "A", email: "PAT@example.com", password: "secret12" }), 409);

    repo.findUserByEmail = async () => null;
    let saved;
    repo.createUser = async (data) => (saved = user({ ...data, id: "new" }));
    const created = await service.register({ name: " New ", email: "New@Example.com", password: "secret12" });
    assert.strictEqual(saved.email, "new@example.com");
    assert.strictEqual(saved.name, "New");
    assert.ok(await bcrypt.compare("secret12", saved.passwordHash));
    assert.strictEqual(created.hasPassword, true);
    assert.ok(!("passwordHash" in created));
  });

  await test("login answers the same 401 for a wrong password, unknown email or Google-only account", async () => {
    repo.findUserByEmail = async () => user();
    const ok = await service.login({ email: " PAT@example.com ", password: "password123" });
    assert.strictEqual(ok.id, "cl_user");
    await expectStatus(service.login({ email: "pat@example.com", password: "nope" }), 401, "Invalid email or password");
    repo.findUserByEmail = async () => null;
    await expectStatus(service.login({ email: "x@example.com", password: "password123" }), 401, "Invalid email or password");
    repo.findUserByEmail = async () => user({ passwordHash: null });
    await expectStatus(service.login({ email: "pat@example.com", password: "password123" }), 401, "Invalid email or password");
  });

  await test("Google sign-in requires a known provider and an email", async () => {
    await expectStatus(service.signInWithProvider({ provider: "github", providerAccountId: "1", email: "a@b.co" }), 400, "provider");
    await expectStatus(service.signInWithProvider({ provider: "google", email: "a@b.co" }), 400, "providerAccountId");
    let args;
    repo.upsertProviderUser = async (a) => ((args = a), { user: user({ passwordHash: null }), created: true });
    const result = await service.signInWithProvider({ provider: "Google", providerAccountId: "sub-1", email: "A@B.co", emailVerified: true });
    assert.strictEqual(args.provider, "google");
    assert.strictEqual(args.email, "a@b.co");
    assert.strictEqual(args.emailVerified, true);
    assert.strictEqual(result.created, true);
    assert.strictEqual(result.user.hasPassword, false);
  });

  await test("account routes reject unknown and malformed ids", async () => {
    repo.findUserById = async () => null;
    await expectStatus(service.getUser("missing"), 404);
    await expectStatus(service.getUser("../etc"), 404);
  });

  await test("changePassword checks the current password and refuses Google-only accounts", async () => {
    repo.findUserById = async () => user();
    await expectStatus(service.changePassword("cl_user", { currentPassword: "password123", newPassword: "123" }), 400);
    await expectStatus(service.changePassword("cl_user", { currentPassword: "wrong", newPassword: "newpass99" }), 401);
    let saved;
    repo.updateUser = async (id, data) => ((saved = data), user());
    await service.changePassword("cl_user", { currentPassword: "password123", newPassword: "newpass99" });
    assert.ok(await bcrypt.compare("newpass99", saved.passwordHash));
    repo.findUserById = async () => user({ passwordHash: null });
    await expectStatus(service.changePassword("cl_user", { currentPassword: "x", newPassword: "newpass99" }), 400, "Google");
  });

  await test("recordVideoView needs a course and video and returns the course's views", async () => {
    repo.findUserById = async () => user();
    await expectStatus(service.recordVideoView("cl_user", { courseId: "c1" }), 400, "videoId");
    let recorded;
    repo.recordVideoView = async (...a) => (recorded = a);
    repo.listVideoViews = async (id, courseId) => [{ courseId, videoId: "v1", viewedAt: new Date() }];
    const views = await service.recordVideoView("cl_user", { courseId: "c1", videoId: "v1" });
    assert.deepStrictEqual(recorded, ["cl_user", "c1", "v1"]);
    assert.strictEqual(views.length, 1);
  });

  await test("listLegacyRegistrations filters by status", async () => {
    repo.findUserById = async () => user();
    let status;
    repo.listLegacyRegistrations = async (id, s) => ((status = s), [{ id: "r1", amount: "5000", status: "paid" }]);
    const rows = await service.listLegacyRegistrations("cl_user", { status: "PAID" });
    assert.strictEqual(status, "paid");
    assert.strictEqual(rows[0].amount, 5000);
  });

  console.log("\n" + "=".repeat(80));
  console.log(`WEBSITE ACCOUNT TESTS SUMMARY: Passed: ${passed}, Failed: ${failed}`);
  console.log("=".repeat(80) + "\n");
  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  console.error("Test runner crashed:", error);
  process.exit(1);
});
