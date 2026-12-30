const {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  GetObjectCommand,
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const env = require("../config/env");

let s3Client = null;

/**
 * Files are kept in Cloudflare R2 when it is configured. Without R2 (local development, or a
 * single-server install) they are kept on this server's disk under FILE_STORAGE_DIR and served
 * through /api/files with the same kind of short-lived signed link R2 would give.
 */
const LOCAL_DIR = path.resolve(process.env.FILE_STORAGE_DIR || path.join(__dirname, "../../uploads/files"));
const LOCAL_URL_PREFIX = "/api/files/";

const isPlaceholder = (value) => !value || /^your[_-]/i.test(String(value));

function isR2Configured() {
  return !(
    isPlaceholder(env.R2.ACCOUNT_ID) ||
    isPlaceholder(env.R2.ACCESS_KEY_ID) ||
    isPlaceholder(env.R2.SECRET_ACCESS_KEY) ||
    !env.R2.BUCKET_NAME
  );
}

const apiBase = () => (env.API_URL || "").replace(/\/$/, "");

/** Absolute path of a stored key, refusing anything that escapes the storage folder */
function localPath(key) {
  const full = path.resolve(LOCAL_DIR, key);
  if (!full.startsWith(LOCAL_DIR + path.sep)) {
    const error = new Error("Invalid file key");
    error.statusCode = 400;
    throw error;
  }
  return full;
}

function signLocal(key, exp, disposition, name) {
  const secret = env.JWT_ACCESS_SECRET || "local-file-secret";
  return crypto.createHmac("sha256", secret).update(`${key}|${exp}|${disposition}|${name}`).digest("base64url");
}

/**
 * Check a signed local file link. Returns { filePath, disposition, name } or throws 403/404.
 * @param {string} key
 * @param {object} query { exp, d, n, sig }
 */
function verifyLocalLink(key, query = {}) {
  const exp = Number(query.exp);
  const disposition = query.d === "attachment" ? "attachment" : "inline";
  const name = typeof query.n === "string" ? query.n : "";
  const expected = signLocal(key, exp, disposition, name);
  const given = String(query.sig || "");
  const valid =
    Number.isFinite(exp) &&
    exp * 1000 > Date.now() &&
    given.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  if (!valid) {
    const error = new Error("This link has expired or is not valid");
    error.statusCode = 403;
    throw error;
  }
  const filePath = localPath(key);
  if (!fs.existsSync(filePath)) {
    const error = new Error("File not found");
    error.statusCode = 404;
    throw error;
  }
  return { filePath, disposition, name };
}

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
      // Otherwise a signed upload link carries the checksum of an empty body, and R2 refuses the real one
      requestChecksumCalculation: "WHEN_REQUIRED",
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
  if (!isR2Configured()) {
    const key = `${folder}/${Date.now()}-${crypto.randomBytes(6).toString("hex")}-${sanitizeFilename(originalname)}`;
    const filePath = localPath(key);
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, buffer);
    return { key, fileUrl: `${apiBase()}${LOCAL_URL_PREFIX}${key}` };
  }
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
  if (!isR2Configured()) {
    try {
      await fs.promises.unlink(localPath(key));
    } catch (err) {
      if (err.code !== "ENOENT") console.error(`Failed to delete local file '${key}':`, err.message);
    }
    return;
  }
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

  const localIndex = fileUrl.indexOf(LOCAL_URL_PREFIX);
  if (localIndex !== -1) return fileUrl.slice(localIndex + LOCAL_URL_PREFIX.length).split(/[?#]/)[0];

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

  if (!isR2Configured()) {
    const ttl = Number(expiresIn) > 0 ? Number(expiresIn) : env.R2.SIGNED_URL_TTL_SECONDS || 300;
    const exp = Math.floor(Date.now() / 1000) + ttl;
    const disposition = inline ? "inline" : "attachment";
    const name = downloadFileName ? sanitizeFilename(downloadFileName) : "";
    const query = new URLSearchParams({ exp: String(exp), d: disposition, n: name, sig: signLocal(key, exp, disposition, name) });
    return `${apiBase()}${LOCAL_URL_PREFIX}${key}?${query.toString()}`;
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

/** Store a small text object under an exact key */
async function putText(key, text, contentType) {
  if (!isR2Configured()) return writeLocalFile(key, Buffer.from(text, "utf8"));
  await getS3Client().send(new PutObjectCommand({ Bucket: env.R2.BUCKET_NAME, Key: key, Body: text, ContentType: contentType }));
}

async function writeLocalFile(key, buffer) {
  const target = localPath(key);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await fs.promises.writeFile(target, buffer);
}

/** A short-lived link a browser can PUT one file to, straight into storage */
async function getSignedUploadUrl({ key, expiresIn }) {
  if (!isR2Configured()) {
    const exp = Math.floor(Date.now() / 1000) + expiresIn;
    return `${apiBase()}${LOCAL_URL_PREFIX}${key}?${new URLSearchParams({ exp: String(exp), sig: signLocal(key, exp, "upload", "") })}`;
  }
  return getSignedUrl(getS3Client(), new PutObjectCommand({ Bucket: env.R2.BUCKET_NAME, Key: key }), { expiresIn });
}

/** Save a file sent to a local upload link (only without R2), after checking the link */
async function saveLocalUpload(key, query, buffer) {
  const exp = Number(query.exp);
  const expected = signLocal(key, exp, "upload", "");
  const given = String(query.sig || "");
  if (
    isR2Configured() ||
    !(exp * 1000 > Date.now()) ||
    given.length !== expected.length ||
    !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))
  ) {
    const error = new Error("This link has expired or is not valid");
    error.statusCode = 403;
    throw error;
  }
  await writeLocalFile(key, buffer);
}

/** Every object under a folder (prefix ends with "/"), as { key, size } */
async function listPrefix(prefix) {
  if (!isR2Configured()) {
    const dir = localPath(prefix.slice(0, -1));
    const names = await fs.promises.readdir(dir).catch(() => []);
    return Promise.all(names.map(async (n) => ({ key: `${prefix}${n}`, size: (await fs.promises.stat(path.join(dir, n))).size })));
  }
  const found = [];
  let token;
  do {
    const page = await getS3Client().send(
      new ListObjectsV2Command({ Bucket: env.R2.BUCKET_NAME, Prefix: prefix, ContinuationToken: token })
    );
    found.push(...(page.Contents || []).map((o) => ({ key: o.Key, size: o.Size })));
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return found;
}

/** Read a small stored object (e.g. an HLS playlist) as text */
async function readText(key) {
  if (!isR2Configured()) return fs.promises.readFile(localPath(key), "utf8");
  const res = await getS3Client().send(new GetObjectCommand({ Bucket: env.R2.BUCKET_NAME, Key: key }));
  return res.Body.transformToString("utf8");
}

/** Read a stored file into memory (for the in-LMS viewer; materials are small) */
async function readBuffer(key) {
  if (!isR2Configured()) return fs.promises.readFile(localPath(key));
  const res = await getS3Client().send(new GetObjectCommand({ Bucket: env.R2.BUCKET_NAME, Key: key }));
  return Buffer.from(await res.Body.transformToByteArray());
}

/** Delete every object under a folder (prefix ends with "/") */
async function deletePrefix(prefix) {
  if (!prefix || !prefix.endsWith("/")) return;
  if (!isR2Configured()) {
    await fs.promises.rm(localPath(prefix.slice(0, -1)), { recursive: true, force: true });
    return;
  }
  const client = getS3Client();
  let token;
  do {
    const listed = await client.send(
      new ListObjectsV2Command({ Bucket: env.R2.BUCKET_NAME, Prefix: prefix, ContinuationToken: token })
    );
    const objects = (listed.Contents || []).map((o) => ({ Key: o.Key }));
    if (objects.length) {
      await client.send(new DeleteObjectsCommand({ Bucket: env.R2.BUCKET_NAME, Delete: { Objects: objects } }));
    }
    token = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (token);
}

module.exports = {
  readBuffer,
  putText,
  getSignedUploadUrl,
  saveLocalUpload,
  listPrefix,
  readText,
  deletePrefix,
  isR2Configured,
  verifyLocalLink,
  LOCAL_DIR,
  uploadFile,
  deleteFile,
  sanitizeFilename,
  getS3Client,
  extractKeyFromUrl,
  getSignedDownloadUrl,
};
