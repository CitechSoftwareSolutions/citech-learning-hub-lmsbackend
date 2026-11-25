/**
 * Private storage for bank-transfer slips.
 *
 * Slips show bank account details, so unlike lecture materials they are NEVER
 * given a public URL: files are only reachable through the authenticated
 * /api/payment-slips/:id/file endpoint, which streams them after an access check.
 *
 * Two drivers, chosen per call from the environment:
 *   - R2    when Cloudflare R2 credentials are configured. Uses R2_SLIP_BUCKET_NAME
 *           if set (recommended: a bucket with NO public access), otherwise the
 *           main bucket under the "payment-slips/" prefix.
 *   - local otherwise: files in SLIP_STORAGE_DIR (default <backend>/uploads/payment-slips).
 *           Fine for development; on hosts with ephemeral disks configure R2.
 *
 * Object keys are random (128 bits) and strictly validated before any file
 * access, so a tampered database value can never point outside the store.
 */
const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { GetObjectCommand, PutObjectCommand, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const storage = require("./storage.service");
const env = require("../config/env");

const KEY_PATTERN = /^[a-f0-9]{32}\.(jpg|png|webp|pdf)$/;
const R2_PREFIX = "payment-slips/";

function isValidKey(key) {
  return typeof key === "string" && KEY_PATTERN.test(key);
}

function assertValidKey(key) {
  if (!isValidKey(key)) {
    const error = new Error("Invalid slip file key");
    error.statusCode = 400;
    throw error;
  }
}

function usesR2() {
  return Boolean(env.R2.ACCOUNT_ID && env.R2.ACCESS_KEY_ID && env.R2.SECRET_ACCESS_KEY);
}

function r2Bucket() {
  return process.env.R2_SLIP_BUCKET_NAME || env.R2.BUCKET_NAME;
}

function localDir() {
  return process.env.SLIP_STORAGE_DIR || path.join(__dirname, "..", "..", "uploads", "payment-slips");
}

function localPath(key) {
  assertValidKey(key);
  return path.join(localDir(), key);
}

/**
 * Store a slip file and return its private key.
 * @param {{ buffer: Buffer, ext: string, mime: string }} file
 * @returns {Promise<string>}
 */
async function saveSlip({ buffer, ext, mime }) {
  const key = `${crypto.randomBytes(16).toString("hex")}.${ext}`;
  assertValidKey(key);

  if (usesR2()) {
    await storage.getS3Client().send(
      new PutObjectCommand({
        Bucket: r2Bucket(),
        Key: `${R2_PREFIX}${key}`,
        Body: buffer,
        ContentType: mime,
      })
    );
    return key;
  }

  await fs.mkdir(localDir(), { recursive: true });
  // "wx": never overwrite an existing file
  await fs.writeFile(localPath(key), buffer, { flag: "wx" });
  return key;
}

/**
 * Read a stored slip.
 * @param {string} key
 * @returns {Promise<Buffer>}
 */
async function readSlip(key) {
  assertValidKey(key);

  if (usesR2()) {
    const result = await storage.getS3Client().send(
      new GetObjectCommand({ Bucket: r2Bucket(), Key: `${R2_PREFIX}${key}` })
    );
    return Buffer.from(await result.Body.transformToByteArray());
  }

  return fs.readFile(localPath(key));
}

/**
 * Delete a stored slip. Never throws: it is used for clean-up after a failure.
 * @param {string} key
 */
async function deleteSlip(key) {
  if (!isValidKey(key)) return;
  try {
    if (usesR2()) {
      await storage
        .getS3Client()
        .send(new DeleteObjectCommand({ Bucket: r2Bucket(), Key: `${R2_PREFIX}${key}` }));
    } else {
      await fs.unlink(localPath(key));
    }
  } catch (err) {
    console.error(`[SlipStorage] Failed to delete slip file ${key}:`, err.message);
  }
}

module.exports = { saveSlip, readSlip, deleteSlip, isValidKey, usesR2 };
