require("dotenv").config();

module.exports = {
  PORT: Number(process.env.PORT) || 4000,
  API_URL: process.env.API_URL || `http://localhost:${Number(process.env.PORT) || 4000}`,
  CORS_ORIGIN: process.env.CORS_ORIGIN || "http://localhost:3000",
  NODE_ENV: process.env.NODE_ENV || "development",
  DATABASE_URL: process.env.DATABASE_URL,
  JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET,
  JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET,
  R2: {
    ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
    ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    BUCKET_NAME: process.env.R2_BUCKET_NAME,
    PUBLIC_BASE_URL: process.env.R2_PUBLIC_BASE_URL,
    SIGNED_URL_TTL_SECONDS: parseInt(process.env.R2_SIGNED_URL_TTL_SECONDS || "300", 10),
    get ENDPOINT() {
      return process.env.R2_ACCOUNT_ID
        ? `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`
        : undefined;
    },
  },
  MAX_FILE_SIZE_MB: parseInt(process.env.MAX_FILE_SIZE_MB || "50", 10),
  FRONTEND_URL: process.env.FRONTEND_URL || "http://localhost:3000",
  // Commercial Bank MPGS hosted checkout, used for mock exam bookings
  MPGS: {
    MERCHANT_ID: process.env.MPGS_MERCHANT_ID,
    API_PASSWORD: process.env.MPGS_API_PASSWORD,
    GATEWAY_URL: (process.env.MPGS_GATEWAY_URL || "").replace(/\/$/, ""),
    API_VERSION: process.env.MPGS_API_VERSION || "100",
    CURRENCY: process.env.MPGS_CURRENCY || "LKR",
  },
  // Sites the payment gateway may send a candidate back to after checkout
  PAYMENT_RETURN_ORIGINS: (
    process.env.PAYMENT_RETURN_ORIGINS ||
    "https://citech.example,https://www.citech.example,https://lms.citech.example"
  )
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean),
  // Public website, linked from mock exam payment emails for website bookings
  WEBSITE_URL: (process.env.WEBSITE_URL || "https://citech.example").replace(/\/$/, ""),
  // Shared secret the public website sends (header x-website-api-key) to read
  // privileged data, e.g. which courses a website account has paid for
  WEBSITE_API_KEY: process.env.WEBSITE_API_KEY || "",
  // Where website course payments are reported (defaults to the SMTP sender)
  REGISTRATION_NOTIFY_EMAIL: process.env.REGISTRATION_NOTIFY_EMAIL || process.env.SMTP_USER || "",
  // Time zone exam dates are shown in (emails)
  EXAM_TIMEZONE: process.env.EXAM_TIMEZONE || "Asia/Colombo",
  SMTP: {
    SERVICE: process.env.SMTP_SERVICE,
    HOST: process.env.SMTP_HOST,
    PORT: parseInt(process.env.SMTP_PORT || "587", 10),
    USER: process.env.SMTP_USER,
    PASS: process.env.SMTP_PASS,
    FROM: process.env.EMAIL_FROM || process.env.SMTP_USER || "CITECH LMS <no-reply@citech.example>",
    SECURE: process.env.SMTP_SECURE === "true" || process.env.SMTP_PORT === "465",
  },
};

