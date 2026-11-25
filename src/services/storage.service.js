const {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const path = require("path");
const crypto = require("crypto");
const env = require("../config/env");

let s3Client = null;

/**
 * Initialize and get the S3/R2 client instance
 * @returns {S3Client}
 */
function getS3Client() {
  if (!s3Client) {
    if (!env.R2.ACCOUNT_ID || !env.R2.ACCESS_KEY_ID || !env.R2.SECRET_ACCESS_KEY) {
      const error = new Error("Cloudflare R2 storage credentials are not configured in environment");
      error.statusCode = 500;
      throw error;
    }

    s3Client = new S3Client({
      region: "auto",
      endpoint: env.R2.ENDPOINT,
      credentials: {
        accessKeyId: env.R2.ACCESS_KEY_ID,
        secretAccessKey: env.R2.SECRET_ACCESS_KEY,
      },
    });
  }
  return s3Client;
}

/**
 * Sanitize a filename to only alphanumeric characters, dots, dashes, and underscores
 * @param {string} originalName
 * @returns {string}
 */
function sanitizeFilename(originalName) {
  if (!originalName || typeof originalName !== "string") {
    return "file";
  }
  const ext = path.extname(originalName).toLowerCase();
  const baseName = path.basename(originalName, ext);
  const cleanBase = baseName
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_{2,}/g, "_")
    .slice(0, 50);
  return `${cleanBase || "file"}${ext}`;
}

/**
 * Upload a file buffer to Cloudflare R2
 * @param {object} params
 * @param {Buffer} params.buffer
 * @param {string} params.originalname
 * @param {string} params.mimetype
 * @param {string} [params.folder]
 * @returns {Promise<{ key: string, fileUrl: string }>}
 */
async function uploadFile({ buffer, originalname, mimetype, folder = "materials" }) {
  const client = getS3Client();
  const bucket = env.R2.BUCKET_NAME;

  if (!bucket) {
    const error = new Error("R2_BUCKET_NAME is not configured");
    error.statusCode = 500;
    throw error;
  }

  const timestamp = Date.now();
  const randomHex = crypto.randomBytes(6).toString("hex");
  const cleanName = sanitizeFilename(originalname);
  const key = `${folder}/${timestamp}-${randomHex}-${cleanName}`;


  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: buffer,
    ContentType: mimetype,
  });

  await client.send(command);

  let fileUrl;
  if (env.R2.PUBLIC_BASE_URL) {
    const baseUrl = env.R2.PUBLIC_BASE_URL.replace(/\/$/, "");
    fileUrl = `${baseUrl}/${key}`;
  } else {
    fileUrl = `${env.R2.ENDPOINT}/${bucket}/${key}`;
  }

  return {
    key,
    fileUrl,
  };
}

/**
 * Delete an object from Cloudflare R2 (for cleanup on failure)
 * @param {string} key
 * @returns {Promise<void>}
 */
async function deleteFile(key) {
  if (!key) return;
  try {
    const client = getS3Client();
    const bucket = env.R2.BUCKET_NAME;
    if (!bucket) return;

    const command = new DeleteObjectCommand({
      Bucket: bucket,
      Key: key,
    });
    await client.send(command);
  } catch (err) {
    console.error(`Failed to delete orphaned R2 file with key '${key}':`, err.message);
  }
}

/**
 * Extract R2 object key from a public fileUrl if it belongs to managed storage
 * @param {string} fileUrl
 * @returns {string|null}
 */
function extractKeyFromUrl(fileUrl) {
  if (!fileUrl || typeof fileUrl !== "string") return null;

  if (env.R2.PUBLIC_BASE_URL) {
    const baseUrl = env.R2.PUBLIC_BASE_URL.replace(/\/$/, "");
    if (fileUrl.startsWith(`${baseUrl}/`)) {
      return fileUrl.slice(baseUrl.length + 1);
    }
  }

  if (env.R2.ENDPOINT && env.R2.BUCKET_NAME) {
    const bucketUrl = `${env.R2.ENDPOINT}/${env.R2.BUCKET_NAME}`;
    if (fileUrl.startsWith(`${bucketUrl}/`)) {
      return fileUrl.slice(bucketUrl.length + 1);
    }
  }

  const match = fileUrl.match(/((?:materials|recordings|covers|slips|announcements)\/[^?#]+)/);
  if (match) {
    return match[1];
  }

  return null;
}

/**
 * Build a short-lived, signed GET URL for a private R2 object.
 *
 * The bucket is not served from a public domain, so a stored fileUrl cannot be
 * handed to a browser as-is. Callers redirect to the URL returned here instead.
 *
 * @param {object} params
 * @param {string} params.key                 R2 object key
 * @param {string} [params.downloadFileName]  Filename the browser should save as
 * @param {boolean} [params.inline]           Display in-browser instead of downloading
 * @param {number} [params.expiresIn]         Lifetime in seconds
 * @returns {Promise<string>}
 */
async function getSignedDownloadUrl({ key, downloadFileName, inline = false, expiresIn } = {}) {
  if (!key) {
    const error = new Error("Storage object key is required to build a download URL");
    error.statusCode = 500;
    throw error;
  }

  const client = getS3Client();
  const bucket = env.R2.BUCKET_NAME;

  if (!bucket) {
    const error = new Error("R2_BUCKET_NAME is not configured");
    error.statusCode = 500;
    throw error;
  }

  const commandInput = {
    Bucket: bucket,
    Key: key,
  };

  if (downloadFileName) {
    const safeName = sanitizeFilename(downloadFileName);
    const disposition = inline ? "inline" : "attachment";
    commandInput.ResponseContentDisposition = `${disposition}; filename="${safeName}"`;
  }

  const ttl = Number(expiresIn) > 0 ? Number(expiresIn) : env.R2.SIGNED_URL_TTL_SECONDS || 300;

  return await getSignedUrl(client, new GetObjectCommand(commandInput), { expiresIn: ttl });
}

module.exports = {
  uploadFile,
  deleteFile,
  sanitizeFilename,
  getS3Client,
  extractKeyFromUrl,
  getSignedDownloadUrl,
};
