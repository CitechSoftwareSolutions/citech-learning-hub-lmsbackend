const nodemailer = require("nodemailer");
const { SMTP, FRONTEND_URL, NODE_ENV, EXAM_TIMEZONE } = require("../config/env");

const escapeHtml = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

class EmailService {
  constructor() {
    this.transporter = null;
    this.isEthereal = false;
    this.initTransporter();
  }

  async initTransporter() {
    if (SMTP.SERVICE && SMTP.USER && SMTP.PASS) {
      const sanitizedPass = SMTP.SERVICE.toLowerCase() === "gmail" ? SMTP.PASS.replace(/\s+/g, "") : SMTP.PASS.trim();
      this.transporter = nodemailer.createTransport({
        service: SMTP.SERVICE,
        auth: {
          user: SMTP.USER.trim(),
          pass: sanitizedPass,
        },
      });
      console.log(`[EmailService] 🚀 SMTP Transporter configured with service: "${SMTP.SERVICE}" (User: ${SMTP.USER})`);
      this.verifyConnection();
    } else if (SMTP.HOST && SMTP.USER && SMTP.PASS) {
      this.transporter = nodemailer.createTransport({
        host: SMTP.HOST,
        port: SMTP.PORT,
        secure: SMTP.SECURE,
        auth: {
          user: SMTP.USER,
          pass: SMTP.PASS,
        },
        tls: {
          rejectUnauthorized: false,
        },
      });
      console.log(`[EmailService] 🚀 SMTP Transporter configured for ${SMTP.HOST}:${SMTP.PORT} (User: ${SMTP.USER})`);
      this.verifyConnection();
    } else {
      try {
        console.warn("[EmailService] ⚠️ No production SMTP configured in .env (SMTP_HOST / SMTP_USER / SMTP_PASS).");
        console.log("[EmailService] Generating Ethereal test inbox sandbox for development preview...");
        const testAccount = await nodemailer.createTestAccount();
        this.transporter = nodemailer.createTransport({
          host: "smtp.ethereal.email",
          port: 587,
          secure: false,
          auth: {
            user: testAccount.user,
            pass: testAccount.pass,
          },
        });
        this.isEthereal = true;
        console.log(`[EmailService] 📬 Ethereal test sandbox active (${testAccount.user}). NOTE: Emails will NOT reach real recipient inboxes until valid SMTP credentials are set in .env.`);
      } catch (err) {
        console.warn("[EmailService] Could not create Ethereal test account:", err.message);
      }
    }
  }

  async verifyConnection() {
    if (!this.transporter) return;
    try {
      await this.transporter.verify();
      console.log("[EmailService] ✅ SMTP Connection verified successfully! Outgoing emails are ready to be delivered to real inboxes.");
    } catch (error) {
      console.error("[EmailService] ❌ SMTP Connection verification failed:", error.message);
      console.error("[EmailService] Please check your SMTP_HOST, SMTP_PORT, SMTP_USER, and SMTP_PASS (or Gmail App Password) in .env.");
    }
  }


  /**
   * Send Welcome Onboarding Email to newly created student
   * @param {Object} params
   * @param {string} params.to - Student email address
   * @param {string} params.fullName - Student full name
   * @param {string} params.studentCode - Student code (e.g. STU-12345)
   * @param {string} params.initialPassword - Plain text initial password
   * @param {string} [params.courseName] - Optional enrolled course name
   * @param {string} [params.batchName] - Optional enrolled batch name
   * @param {string} [params.whatsappUrl] - Optional WhatsApp group invite link of the batch
   * @returns {Promise<{ sent: boolean, messageId?: string, previewUrl?: string }>}
   */
  async sendStudentWelcomeEmail({
    to,
    fullName,
    studentCode,
    initialPassword,
    courseName,
    batchName,
    whatsappUrl,
  }) {
    const queryParams = new URLSearchParams();
    if (to) queryParams.set("email", to);
    if (initialPassword) queryParams.set("initial", initialPassword);
    const queryString = queryParams.toString();
    const loginUrl = `${FRONTEND_URL}/login${queryString ? `?${queryString}` : ""}`;
    const fromAddress = SMTP.FROM || `CITECH LMS <${SMTP.USER || "no-reply@citech.example"}>`;
    const subject = `Welcome to CITECH LMS - Your Student Portal Access Details`;

    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Welcome to CITECH LMS</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f5f8ff; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f5f8ff; padding: 40px 15px;">
    <tr>
      <td align="center">
        <!-- Main Container -->
        <table role="presentation" width="100%" style="max-width: 580px; background-color: #ffffff; border-radius: 18px; border: 1px solid #e2e8f0; box-shadow: 0 10px 25px -5px rgba(0, 108, 73, 0.08); overflow: hidden;" cellspacing="0" cellpadding="0">
          
          <!-- Header Banner -->
          <tr>
            <td style="background: linear-gradient(135deg, #1d4ed8 0%, #1e3a8a 100%); padding: 32px 30px; text-align: center;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td align="center">
                    <h1 style="color: #ffffff; font-size: 24px; font-weight: 700; margin: 0; letter-spacing: -0.5px;">CITECH LMS</h1>
                    <p style="color: #dbeafe; font-size: 13px; margin: 6px 0 0 0; font-weight: 500;">Postgraduate Training & Assessment Portal</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Body Content -->
          <tr>
            <td style="padding: 36px 32px 28px 32px;">
              <h2 style="color: #0f172a; font-size: 20px; font-weight: 600; margin: 0 0 14px 0;">Welcome, ${fullName}!</h2>
              <p style="color: #475569; font-size: 14px; line-height: 1.6; margin: 0 0 24px 0;">
                Your student account has been successfully created. You can now access your enrolled courses, modules, mock exams, and resources.
              </p>

              <!-- Credentials Box -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #eff6ff; border: 1.5px solid #bfdbfe; border-radius: 12px; margin-bottom: 26px;">
                <tr>
                  <td style="padding: 20px 22px;">
                    <div style="font-size: 12px; font-weight: 700; color: #1d4ed8; text-transform: uppercase; letter-spacing: 0.6px; margin-bottom: 14px;">
                      Your Sign-In Credentials
                    </div>
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                      <tr>
                        <td style="padding: 6px 0; color: #64748b; font-size: 13px; width: 130px; font-weight: 500;">Email:</td>
                        <td style="padding: 6px 0; color: #0f172a; font-size: 14px; font-weight: 600; font-family: monospace;">${to}</td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #64748b; font-size: 13px; font-weight: 500;">Temporary Password:</td>
                        <td style="padding: 6px 0; color: #1d4ed8; font-size: 15px; font-weight: 700; font-family: monospace; background: #ffffff; padding: 4px 8px; border-radius: 6px; border: 1px dashed #93c5fd; display: inline-block;">${initialPassword}</td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #64748b; font-size: 13px; font-weight: 500;">Student ID:</td>
                        <td style="padding: 6px 0; color: #334155; font-size: 13px; font-weight: 600;">${studentCode}</td>
                      </tr>
                      ${
                        courseName
                          ? `<tr>
                        <td style="padding: 6px 0; color: #64748b; font-size: 13px; font-weight: 500;">Enrolled Course:</td>
                        <td style="padding: 6px 0; color: #334155; font-size: 13px; font-weight: 600;">${courseName}${batchName ? ` (${batchName})` : ""}</td>
                      </tr>`
                          : ""
                      }
                    </table>
                  </td>
                </tr>
              </table>

              <!-- CTA Button -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom: 28px;">
                <tr>
                  <td align="center">
                    <a href="${loginUrl}" target="_blank" style="display: inline-block; background-color: #1d4ed8; color: #ffffff; font-size: 15px; font-weight: 600; text-decoration: none; padding: 14px 34px; border-radius: 10px; box-shadow: 0 4px 12px rgba(0, 108, 73, 0.28); transition: background-color 0.2s ease;">
                      Sign In to Student Portal
                    </a>
                  </td>
                </tr>
              </table>

              ${this._whatsappHtml(whatsappUrl)}

              <!-- Instructions / Security Notice -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f8fafc; border-left: 3px solid #1d4ed8; padding: 12px 16px; border-radius: 0 8px 8px 0; margin-bottom: 24px;">
                <tr>
                  <td>
                    <p style="margin: 0; color: #475569; font-size: 12px; line-height: 1.5;">
                      <strong>First-Time Sign-In:</strong> When you click the sign-in button above, you will be prompted to set your own permanent private password before accessing your student dashboard.
                    </p>
                  </td>
                </tr>
              </table>

              <p style="color: #64748b; font-size: 13px; line-height: 1.5; margin: 0;">
                If you need assistance logging in, please contact your course administrator.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #fafbfc; border-top: 1px solid #e2e8f0; padding: 20px 32px; text-align: center;">
              <p style="color: #94a3b8; font-size: 11px; margin: 0; line-height: 1.4;">
                &copy; ${new Date().getFullYear()} CITECH LMS Platform. All rights reserved.<br>
                This email was sent to ${to} for LMS account registration.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `;

    const textContent = `
Welcome to CITECH LMS, ${fullName}!

Your student account has been created with the following sign-in credentials:

- Login Email: ${to}
- Initial Password: ${initialPassword}
- Student Code: ${studentCode}
${courseName ? `- Enrolled Course: ${courseName}\n` : ""}
Sign in here: ${loginUrl}
${this._whatsappText(whatsappUrl)}
Please keep these credentials safe and change your password upon login.

Regards,
CITECH LMS Administration Team
    `;

    // Ensure transporter is ready
    if (!this.transporter) {
      await this.initTransporter();
    }

    if (this.transporter) {
      try {
        const info = await this.transporter.sendMail({
          from: fromAddress,
          to,
          replyTo: SMTP.USER || undefined,
          subject,
          text: textContent,
          html: htmlContent,
          headers: {
            "X-Priority": "3",
            "X-MSMail-Priority": "Normal",
            Importance: "Normal",
          },
        });

        const previewUrl = nodemailer.getTestMessageUrl(info) || undefined;

        console.log("--------------------------------------------------------------------------------");
        if (this.isEthereal) {
          console.log(`📧 [Nodemailer] ⚠️ Ethereal Sandbox Mode: Welcome email mock-sent for: ${to}`);
          if (previewUrl) {
            console.log(`🔗 [Preview in Browser]: ${previewUrl}`);
          }
          console.log(`💡 To deliver to real recipient inboxes, configure SMTP credentials in .env`);
        } else {
          console.log(`📧 [Nodemailer] 🚀 LIVE Email delivered to: ${to} (MessageId: ${info.messageId})`);
        }
        console.log("--------------------------------------------------------------------------------");

        return { sent: true, messageId: info.messageId, previewUrl, isPreview: this.isEthereal };
      } catch (err) {
        console.error(`[EmailService] ❌ Failed to send welcome email to ${to}:`, err.message);
        return { sent: false, error: err.message };
      }
    }

    // Fallback console logger when no transporter exists
    console.log("--------------------------------------------------------------------------------");
    console.log(`📧 [Nodemailer Fallback] OUTGOING STUDENT WELCOME EMAIL`);
    console.log(`To        : ${to}`);
    console.log(`Subject   : ${subject}`);
    console.log(`Student   : ${fullName} (${studentCode})`);
    console.log(`Password  : ${initialPassword}`);
    console.log(`Login URL : ${loginUrl}`);
    console.log("--------------------------------------------------------------------------------");

    return { sent: false, error: "SMTP transporter not initialized" };
  }


  /**
   * Send Password Reset Email
   * @param {Object} params
   * @param {string} params.to - User email address
   * @param {string} params.fullName - User full name
   * @param {string} params.resetUrl - Full password reset URL with token
   * @param {number} [params.expiresInMins=60] - Expiration time in minutes
   * @returns {Promise<{ sent: boolean, messageId?: string, previewUrl?: string }>}
   */
  async sendPasswordResetEmail({ to, fullName, resetUrl, expiresInMins = 60 }) {
    const subject = `CITECH LMS - Password Reset Request`;

    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Reset Your CITECH LMS Password</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f5f8ff; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f5f8ff; padding: 40px 15px;">
    <tr>
      <td align="center">
        <!-- Main Container -->
        <table role="presentation" width="100%" style="max-width: 580px; background-color: #ffffff; border-radius: 18px; border: 1px solid #e2e8f0; box-shadow: 0 10px 25px -5px rgba(0, 108, 73, 0.08); overflow: hidden;" cellspacing="0" cellpadding="0">
          
          <!-- Header Banner -->
          <tr>
            <td style="background: linear-gradient(135deg, #1d4ed8 0%, #1e3a8a 100%); padding: 32px 30px; text-align: center;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td align="center">
                    <div style="display: inline-block; background: rgba(255, 255, 255, 0.15); border-radius: 50%; padding: 12px; margin-bottom: 12px;">
                      <span style="font-size: 28px; line-height: 1;">🔐</span>
                    </div>
                    <h1 style="color: #ffffff; font-size: 24px; font-weight: 700; margin: 0; letter-spacing: -0.5px;">CITECH LMS</h1>
                    <p style="color: #dbeafe; font-size: 13px; margin: 6px 0 0 0; font-weight: 500;">Password Reset Request</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Body Content -->
          <tr>
            <td style="padding: 36px 32px 28px 32px;">
              <h2 style="color: #0f172a; font-size: 20px; font-weight: 600; margin: 0 0 14px 0;">Hello ${fullName || "there"},</h2>
              <p style="color: #475569; font-size: 14px; line-height: 1.6; margin: 0 0 20px 0;">
                We received a request to reset the password associated with your CITECH LMS account (<strong>${to}</strong>).
              </p>
              <p style="color: #475569; font-size: 14px; line-height: 1.6; margin: 0 0 26px 0;">
                To choose a new password, please click the button below. This link will expire in <strong>${expiresInMins} minutes</strong> for security reasons.
              </p>

              <!-- CTA Button -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom: 28px;">
                <tr>
                  <td align="center">
                    <a href="${resetUrl}" target="_blank" style="display: inline-block; background-color: #1d4ed8; color: #ffffff; font-size: 15px; font-weight: 600; text-decoration: none; padding: 14px 36px; border-radius: 10px; box-shadow: 0 4px 12px rgba(0, 108, 73, 0.28); transition: background-color 0.2s ease;">
                      Reset My Password &rarr;
                    </a>
                  </td>
                </tr>
              </table>

              <!-- Alternative Link -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px; margin-bottom: 24px;">
                <tr>
                  <td>
                    <p style="margin: 0 0 6px 0; color: #64748b; font-size: 12px; font-weight: 600;">Button not working? Copy and paste this URL into your browser:</p>
                    <p style="margin: 0; color: #1d4ed8; font-size: 12px; font-family: monospace; word-break: break-all;">
                      ${resetUrl}
                    </p>
                  </td>
                </tr>
              </table>

              <!-- Security Notice -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #fefce8; border-left: 3px solid #eab308; padding: 12px 16px; border-radius: 0 8px 8px 0; margin-bottom: 20px;">
                <tr>
                  <td>
                    <p style="margin: 0; color: #854d0e; font-size: 12px; line-height: 1.5;">
                      <strong>Didn't request this?</strong> If you didn't ask to reset your password, you can safely ignore this email. Your current password remains secure.
                    </p>
                  </td>
                </tr>
              </table>

              <p style="color: #64748b; font-size: 13px; line-height: 1.5; margin: 0;">
                Warm regards,<br>
                <strong>CITECH LMS Security Team</strong>
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #fafbfc; border-top: 1px solid #e2e8f0; padding: 20px 32px; text-align: center;">
              <p style="color: #94a3b8; font-size: 11px; margin: 0; line-height: 1.4;">
                &copy; ${new Date().getFullYear()} CITECH LMS Platform. All rights reserved.<br>
                This automated security email was sent to ${to}.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `;

    const textContent = `
Hello ${fullName || "there"},

We received a request to reset the password for your CITECH LMS account (${to}).

To reset your password, please click the link below (valid for ${expiresInMins} minutes):
${resetUrl}

If you didn't request a password reset, you can safely ignore this email.

Regards,
CITECH LMS Security Team
    `;

    const fromAddress = SMTP.FROM || `CITECH LMS <${SMTP.USER || "no-reply@citech.example"}>`;
    if (!this.transporter) {
      await this.initTransporter();
    }

    if (this.transporter) {
      try {
        const info = await this.transporter.sendMail({
          from: fromAddress,
          to,
          replyTo: SMTP.USER || undefined,
          subject,
          text: textContent,
          html: htmlContent,
          headers: {
            "X-Priority": "3",
            "X-MSMail-Priority": "Normal",
            Importance: "Normal",
          },
        });

        const previewUrl = nodemailer.getTestMessageUrl(info) || undefined;

        console.log("--------------------------------------------------------------------------------");
        if (this.isEthereal) {
          console.log(`📧 [Nodemailer] ⚠️ Ethereal Sandbox Mode: Password reset email mock-sent for: ${to}`);
          if (previewUrl) {
            console.log(`🔗 [Preview in Browser]: ${previewUrl}`);
          }
        } else {
          console.log(`📧 [Nodemailer] 🚀 LIVE Password reset email delivered to: ${to} (MessageId: ${info.messageId})`);
        }
        console.log("--------------------------------------------------------------------------------");

        return { sent: true, messageId: info.messageId, previewUrl, isPreview: this.isEthereal };
      } catch (err) {
        console.error(`[EmailService] ❌ Failed to send password reset email to ${to}:`, err.message);
        return { sent: false, error: err.message };
      }
    }

    // Fallback console logger
    console.log("--------------------------------------------------------------------------------");
    console.log(`📧 [Nodemailer Fallback] OUTGOING PASSWORD RESET EMAIL`);
    console.log(`To        : ${to}`);
    console.log(`Subject   : ${subject}`);
    console.log(`Reset URL : ${resetUrl}`);
    console.log("--------------------------------------------------------------------------------");
    return { sent: false, error: "SMTP transporter not initialized" };
  }

  /**
   * Send Password Reset OTP Email
   * @param {Object} params
   * @param {string} params.to - User email address
   * @param {string} params.fullName - User full name
   * @param {string} params.otpCode - 6-digit OTP code
   * @param {number} [params.expiresInMins=10] - Expiration in minutes
   * @returns {Promise<{ sent: boolean, messageId?: string, previewUrl?: string }>}
   */
  async sendPasswordResetOtpEmail({ to, fullName, otpCode, expiresInMins = 10 }) {
    const subject = `CITECH LMS - Your Verification Code: ${otpCode}`;

    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Your Verification Code - CITECH LMS</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f5f8ff; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f5f8ff; padding: 40px 15px;">
    <tr>
      <td align="center">
        <!-- Main Container -->
        <table role="presentation" width="100%" style="max-width: 540px; background-color: #ffffff; border-radius: 18px; border: 1px solid #e2e8f0; box-shadow: 0 10px 25px -5px rgba(0, 108, 73, 0.08); overflow: hidden;" cellspacing="0" cellpadding="0">
          
          <!-- Header Banner -->
          <tr>
            <td style="background: linear-gradient(135deg, #1d4ed8 0%, #1e3a8a 100%); padding: 30px 28px; text-align: center;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td align="center">
                    <div style="display: inline-block; background: rgba(255, 255, 255, 0.15); border-radius: 50%; padding: 10px; margin-bottom: 10px;">
                      <span style="font-size: 26px; line-height: 1;">🔐</span>
                    </div>
                    <h1 style="color: #ffffff; font-size: 22px; font-weight: 700; margin: 0; letter-spacing: -0.5px;">CITECH LMS</h1>
                    <p style="color: #dbeafe; font-size: 13px; margin: 4px 0 0 0; font-weight: 500;">Password Reset Verification Code</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Body Content -->
          <tr>
            <td style="padding: 34px 30px 26px 30px;">
              <h2 style="color: #0f172a; font-size: 19px; font-weight: 600; margin: 0 0 12px 0;">Hello ${fullName || "there"},</h2>
              <p style="color: #475569; font-size: 14px; line-height: 1.6; margin: 0 0 22px 0;">
                We received a request to reset your password for your CITECH LMS account (<strong>${to}</strong>). Enter the verification code below in your browser:
              </p>

              <!-- OTP Code Display Card -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #eff6ff; border: 2px dashed #1d4ed8; border-radius: 14px; margin-bottom: 24px;">
                <tr>
                  <td align="center" style="padding: 24px 20px;">
                    <div style="font-size: 11px; font-weight: 700; color: #1d4ed8; text-transform: uppercase; letter-spacing: 1.5px; margin-bottom: 8px;">
                      Verification Code
                    </div>
                    <div style="font-size: 36px; font-weight: 800; color: #1d4ed8; letter-spacing: 10px; font-family: monospace; line-height: 1.1;">
                      ${otpCode}
                    </div>
                    <div style="font-size: 12px; color: #64748b; margin-top: 10px; font-weight: 500;">
                      ⏱ Valid for the next <strong>${expiresInMins} minutes</strong>
                    </div>
                  </td>
                </tr>
              </table>

              <!-- Security Notice -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #fefce8; border-left: 3px solid #eab308; padding: 12px 16px; border-radius: 0 8px 8px 0; margin-bottom: 22px;">
                <tr>
                  <td>
                    <p style="margin: 0; color: #854d0e; font-size: 12px; line-height: 1.5;">
                      <strong>Security Tip:</strong> Never share this code with anyone. CITECH LMS staff will never ask you for your verification code.
                    </p>
                  </td>
                </tr>
              </table>

              <p style="color: #64748b; font-size: 13px; line-height: 1.5; margin: 0;">
                If you did not request this code, you can safely ignore this email. Your password will remain unchanged.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #fafbfc; border-top: 1px solid #e2e8f0; padding: 18px 28px; text-align: center;">
              <p style="color: #94a3b8; font-size: 11px; margin: 0; line-height: 1.4;">
                &copy; ${new Date().getFullYear()} CITECH LMS Platform. All rights reserved.<br>
                This automated verification email was sent to ${to}.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `;

    const textContent = `
Hello ${fullName || "there"},

Your CITECH LMS verification code is: ${otpCode}

This code is valid for ${expiresInMins} minutes.

If you didn't request a password reset, you can safely ignore this email.

Regards,
CITECH LMS Security Team
    `;

    const fromAddress = SMTP.FROM || `CITECH LMS <${SMTP.USER || "no-reply@citech.example"}>`;
    if (!this.transporter) {
      await this.initTransporter();
    }

    if (this.transporter) {
      try {
        const info = await this.transporter.sendMail({
          from: fromAddress,
          to,
          replyTo: SMTP.USER || undefined,
          subject,
          text: textContent,
          html: htmlContent,
          headers: {
            "X-Priority": "3",
            "X-MSMail-Priority": "Normal",
            Importance: "Normal",
          },
        });

        const previewUrl = nodemailer.getTestMessageUrl(info) || undefined;

        console.log("--------------------------------------------------------------------------------");
        if (this.isEthereal) {
          console.log(`📧 [Nodemailer] ⚠️ Ethereal Sandbox Mode: OTP email mock-sent for: ${to}`);
          if (previewUrl) {
            console.log(`🔗 [Preview in Browser]: ${previewUrl}`);
          }
        } else {
          console.log(`📧 [Nodemailer] 🚀 LIVE OTP email delivered to: ${to} (MessageId: ${info.messageId}, Code: ${otpCode})`);
        }
        console.log("--------------------------------------------------------------------------------");

        return { sent: true, messageId: info.messageId, previewUrl, isPreview: this.isEthereal };
      } catch (err) {
        console.error(`[EmailService] ❌ Failed to send OTP email to ${to}:`, err.message);
        return { sent: false, error: err.message };
      }
    }

    return { sent: false, error: "SMTP transporter not initialized" };
  }

  /**
   * Send notification to the student's OLD email address when their email is updated
   * @param {Object} params
   * @param {string} params.oldEmail
   * @param {string} params.newEmail
   * @param {string} params.fullName
   * @param {string} [params.studentCode]
   * @returns {Promise<{ sent: boolean, messageId?: string, previewUrl?: string }>}
   */
  async sendStudentEmailChangedNotificationToOldEmail({
    oldEmail,
    newEmail,
    fullName,
    studentCode,
  }) {
    const fromAddress = SMTP.FROM || `CITECH LMS <${SMTP.USER || "no-reply@citech.example"}>`;
    const subject = `Security Notice: Email Address Changed for Your CITECH LMS Account`;

    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${subject}</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; margin: 0; padding: 24px 12px; -webkit-font-smoothing: antialiased;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width: 580px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.06); border: 1px solid #e2e8f0;">
    <!-- Header -->
    <tr>
      <td style="background-color: #1d4ed8; background: linear-gradient(135deg, #1d4ed8 0%, #1e3a8a 100%); padding: 32px 30px; text-align: center;">
        <h1 style="color: #ffffff; font-size: 22px; font-weight: 700; margin: 0; letter-spacing: -0.5px;">CITECH LMS</h1>
        <p style="color: #dbeafe; font-size: 13px; margin: 6px 0 0 0; font-weight: 500;">Account Security Notification</p>
      </td>
    </tr>

    <!-- Body -->
    <tr>
      <td style="padding: 32px 30px 24px 30px;">
        <h2 style="color: #0f172a; font-size: 18px; font-weight: 600; margin: 0 0 12px 0;">Hello ${fullName || "Candidate"},</h2>
        <p style="color: #475569; font-size: 14px; line-height: 1.6; margin: 0 0 20px 0;">
          The email address associated with your CITECH LMS candidate account ${studentCode ? `(<strong>${studentCode}</strong>)` : ""} has been updated by an administrator.
        </p>

        <!-- Change Details Card -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; margin-bottom: 22px;">
          <tr>
            <td style="padding: 16px 20px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td style="padding: 4px 0; color: #64748b; font-size: 12px; width: 120px;">Previous Email:</td>
                  <td style="padding: 4px 0; color: #334155; font-size: 13px; font-weight: 600; text-decoration: line-through;">${oldEmail}</td>
                </tr>
                <tr>
                  <td style="padding: 4px 0; color: #64748b; font-size: 12px;">New Active Email:</td>
                  <td style="padding: 4px 0; color: #1d4ed8; font-size: 13px; font-weight: 700;">${newEmail}</td>
                </tr>
                <tr>
                  <td style="padding: 4px 0; color: #64748b; font-size: 12px;">Effective Date:</td>
                  <td style="padding: 4px 0; color: #334155; font-size: 12px; font-weight: 500;">${new Date().toUTCString()}</td>
                </tr>
              </table>
            </td>
          </tr>
        </table>

        <p style="color: #475569; font-size: 13px; line-height: 1.6; margin: 0 0 20px 0;">
          Going forward, all portal notifications and sign-in activities will be directed to <strong>${newEmail}</strong>. This previous email address can no longer be used for logging in.
        </p>

        <!-- Security Notice -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #fefce8; border-left: 3px solid #eab308; padding: 12px 16px; border-radius: 0 8px 8px 0; margin-bottom: 16px;">
          <tr>
            <td>
              <p style="margin: 0; color: #854d0e; font-size: 12px; line-height: 1.5;">
                <strong>Did not authorize this change?</strong> If you did not request or recognize this update, please contact the CITECH LMS Administrator or support immediately.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- Footer -->
    <tr>
      <td style="background-color: #fafbfc; border-top: 1px solid #e2e8f0; padding: 18px 28px; text-align: center;">
        <p style="color: #94a3b8; font-size: 11px; margin: 0; line-height: 1.4;">
          &copy; ${new Date().getFullYear()} CITECH LMS Platform. All rights reserved.<br>
          This is an automated security advisory sent to ${oldEmail}.
        </p>
      </td>
    </tr>
  </table>
</body>
</html>
    `;

    const textContent = `
Hello ${fullName || "Candidate"},

The email address associated with your CITECH LMS candidate account has been updated:
- Previous Email: ${oldEmail}
- New Active Email: ${newEmail}

Going forward, you can sign in to the portal using ${newEmail} and your existing password.

If you did not authorize this change, please contact the LMS Administrator immediately.

Regards,
CITECH LMS Support Team
    `;

    if (!this.transporter) {
      await this.initTransporter();
    }

    if (this.transporter) {
      try {
        const info = await this.transporter.sendMail({
          from: fromAddress,
          to: oldEmail,
          subject,
          text: textContent,
          html: htmlContent,
        });
        const previewUrl = nodemailer.getTestMessageUrl(info) || undefined;
        console.log(`📧 [EmailService] 🚀 Email-change security notice sent to OLD address: ${oldEmail}`);
        return { sent: true, messageId: info.messageId, previewUrl };
      } catch (err) {
        console.error(`[EmailService] ❌ Failed to send change notice to old email ${oldEmail}:`, err.message);
        return { sent: false, error: err.message };
      }
    }

    return { sent: false, error: "SMTP transporter not initialized" };
  }

  /**
   * Send confirmation and login instructions to the student's NEW email address
   * @param {Object} params
   * @param {string} params.newEmail
   * @param {string} params.oldEmail
   * @param {string} params.fullName
   * @param {string} [params.studentCode]
   * @returns {Promise<{ sent: boolean, messageId?: string, previewUrl?: string }>}
   */
  async sendStudentEmailChangedNotificationToNewEmail({
    newEmail,
    oldEmail,
    fullName,
    studentCode,
  }) {
    const loginUrl = `${FRONTEND_URL}/login`;
    const fromAddress = SMTP.FROM || `CITECH LMS <${SMTP.USER || "no-reply@citech.example"}>`;
    const subject = `Your CITECH LMS Account Email Has Been Updated`;

    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${subject}</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; margin: 0; padding: 24px 12px; -webkit-font-smoothing: antialiased;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width: 580px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.06); border: 1px solid #e2e8f0;">
    <!-- Header -->
    <tr>
      <td style="background-color: #1d4ed8; background: linear-gradient(135deg, #1d4ed8 0%, #1e3a8a 100%); padding: 32px 30px; text-align: center;">
        <h1 style="color: #ffffff; font-size: 22px; font-weight: 700; margin: 0; letter-spacing: -0.5px;">CITECH LMS</h1>
        <p style="color: #dbeafe; font-size: 13px; margin: 6px 0 0 0; font-weight: 500;">Email Address Successfully Updated</p>
      </td>
    </tr>

    <!-- Body -->
    <tr>
      <td style="padding: 32px 30px 24px 30px;">
        <h2 style="color: #0f172a; font-size: 18px; font-weight: 600; margin: 0 0 12px 0;">Hello ${fullName || "Candidate"},</h2>
        <p style="color: #475569; font-size: 14px; line-height: 1.6; margin: 0 0 20px 0;">
          The email address for your CITECH LMS student account ${studentCode ? `(<strong>${studentCode}</strong>)` : ""} has been updated to <strong>${newEmail}</strong>.
        </p>

        <!-- Credentials Box -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 12px; margin-bottom: 24px;">
          <tr>
            <td style="padding: 20px;">
              <div style="font-size: 11px; font-weight: 700; color: #1d4ed8; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 10px;">
                Updated Sign-In Details
              </div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td style="padding: 4px 0; color: #475569; font-size: 13px; width: 120px;">Username / Email:</td>
                  <td style="padding: 4px 0; color: #0f172a; font-size: 13px; font-weight: 700;">${newEmail}</td>
                </tr>
                <tr>
                  <td style="padding: 4px 0; color: #475569; font-size: 13px;">Password:</td>
                  <td style="padding: 4px 0; color: #0f172a; font-size: 13px; font-weight: 600;">(Use your existing password)</td>
                </tr>
                <tr>
                  <td style="padding: 4px 0; color: #475569; font-size: 13px;">Login Portal:</td>
                  <td style="padding: 4px 0; color: #1d4ed8; font-size: 13px; font-weight: 600;">${loginUrl}</td>
                </tr>
              </table>
            </td>
          </tr>
        </table>

        <!-- CTA Button -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom: 22px;">
          <tr>
            <td align="center">
              <a href="${loginUrl}" style="display: inline-block; background-color: #1d4ed8; color: #ffffff; font-size: 14px; font-weight: 700; text-decoration: none; padding: 12px 32px; border-radius: 10px; box-shadow: 0 2px 8px rgba(0,108,73,0.25);">
                Log In with New Email &rarr;
              </a>
            </td>
          </tr>
        </table>

        <p style="color: #64748b; font-size: 12px; line-height: 1.5; margin: 0;">
          Tip: You can change your password anytime after logging in via Account Settings.
        </p>
      </td>
    </tr>

    <!-- Footer -->
    <tr>
      <td style="background-color: #fafbfc; border-top: 1px solid #e2e8f0; padding: 18px 28px; text-align: center;">
        <p style="color: #94a3b8; font-size: 11px; margin: 0; line-height: 1.4;">
          &copy; ${new Date().getFullYear()} CITECH LMS Platform. All rights reserved.<br>
          This notification was sent to ${newEmail}.
        </p>
      </td>
    </tr>
  </table>
</body>
</html>
    `;

    const textContent = `
Hello ${fullName || "Candidate"},

Your CITECH LMS email address has been updated to: ${newEmail}

You can now sign in using this new email and your existing password at:
${loginUrl}

Regards,
CITECH LMS Support Team
    `;

    if (!this.transporter) {
      await this.initTransporter();
    }

    if (this.transporter) {
      try {
        const info = await this.transporter.sendMail({
          from: fromAddress,
          to: newEmail,
          subject,
          text: textContent,
          html: htmlContent,
        });
        const previewUrl = nodemailer.getTestMessageUrl(info) || undefined;
        console.log(`📧 [EmailService] 🚀 Email-change confirmation sent to NEW address: ${newEmail}`);
        return { sent: true, messageId: info.messageId, previewUrl };
      } catch (err) {
        console.error(`[EmailService] ❌ Failed to send confirmation to new email ${newEmail}:`, err.message);
        return { sent: false, error: err.message };
      }
    }

    return { sent: false, error: "SMTP transporter not initialized" };
  }

  /** The "join the WhatsApp group" callout shared by every email that can carry the link */
  _whatsappHtml(url) {
    if (!url) return "";
    return `
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #eff6ff; border: 1.5px solid #93c5fd; border-radius: 12px; margin: 0 0 26px 0;">
                <tr>
                  <td style="padding: 18px 22px; text-align: center;">
                    <div style="font-size: 14px; font-weight: 700; color: #172554; margin-bottom: 6px;">Join our WhatsApp group</div>
                    <div style="font-size: 13px; color: #475569; line-height: 1.5; margin-bottom: 14px;">Announcements and updates are shared there, so please join.</div>
                    <a href="${escapeHtml(url)}" target="_blank" style="display: inline-block; padding: 11px 26px; font-size: 14px; font-weight: 700; color: #ffffff; background-color: #25d366; text-decoration: none; border-radius: 10px;">Join the WhatsApp Group</a>
                  </td>
                </tr>
              </table>`;
  }

  _whatsappText(url) {
    return url ? `\nJoin the WhatsApp group: ${url}\n` : "";
  }

  /**
   * Shared layout of the mock exam booking emails.
   * @param {Object} params
   * @param {string} params.title - Header subtitle
   * @param {string} params.fullName
   * @param {string} params.introHtml - Opening paragraph (already escaped)
   * @param {string} params.boxTitle
   * @param {Array<Array>} params.rows - [label, html value, emphasise?]
   * @param {{label: string, url: string}} [params.button]
   * @param {string} params.footerHtml - Closing paragraph (already escaped)
   */
  _mockExamEmailHtml({ title, fullName, introHtml, boxTitle, rows, button, footerHtml, whatsappUrl }) {
    const rowHtml = rows
      .map(
        ([label, value, strong]) => `
                      <tr>
                        <td style="padding: 7px 0; color: #64748b; font-size: 13px; width: 120px; font-weight: 500; vertical-align: top;">${label}</td>
                        <td style="padding: 7px 0; color: #0f172a; font-size: ${strong ? "16px" : "14px"}; font-weight: ${strong ? 700 : 600};">${value}</td>
                      </tr>`
      )
      .join("");
    const buttonHtml = button
      ? `
              <table role="presentation" cellspacing="0" cellpadding="0" style="margin: 0 auto 26px auto;">
                <tr>
                  <td style="border-radius: 10px; background-color: #1d4ed8;">
                    <a href="${escapeHtml(button.url)}" target="_blank" style="display: inline-block; padding: 13px 32px; font-size: 15px; font-weight: 700; color: #ffffff; text-decoration: none; border-radius: 10px;">${escapeHtml(button.label)}</a>
                  </td>
                </tr>
              </table>`
      : "";

    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f5f8ff; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f5f8ff; padding: 40px 15px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width: 580px; background-color: #ffffff; border-radius: 18px; border: 1px solid #e2e8f0; overflow: hidden;" cellspacing="0" cellpadding="0">
          <tr>
            <td style="background: linear-gradient(135deg, #1d4ed8 0%, #1e3a8a 100%); padding: 32px 30px; text-align: center;">
              <h1 style="color: #ffffff; font-size: 24px; font-weight: 700; margin: 0;">CITECH Learning Hub</h1>
              <p style="color: #dbeafe; font-size: 13px; margin: 6px 0 0 0; font-weight: 500;">${escapeHtml(title)}</p>
            </td>
          </tr>
          <tr>
            <td style="padding: 36px 32px 28px 32px;">
              <h2 style="color: #0f172a; font-size: 20px; font-weight: 600; margin: 0 0 14px 0;">Dear ${escapeHtml(fullName)},</h2>
              <p style="color: #475569; font-size: 14px; line-height: 1.6; margin: 0 0 24px 0;">${introHtml}</p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #eff6ff; border: 1.5px solid #bfdbfe; border-radius: 12px; margin-bottom: 26px;">
                <tr>
                  <td style="padding: 20px 22px;">
                    <div style="font-size: 12px; font-weight: 700; color: #1d4ed8; text-transform: uppercase; letter-spacing: 0.6px; margin-bottom: 10px;">${escapeHtml(boxTitle)}</div>
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">${rowHtml}
                    </table>
                  </td>
                </tr>
              </table>${buttonHtml}${this._whatsappHtml(whatsappUrl)}
              <p style="color: #475569; font-size: 13px; line-height: 1.6; margin: 0;">${footerHtml}</p>
            </td>
          </tr>
          <tr>
            <td style="background-color: #f8fafc; border-top: 1px solid #f1f5f9; padding: 20px 30px; text-align: center;">
              <p style="color: #94a3b8; font-size: 11px; margin: 0;">This is an automated message. Reply to this email if you have any questions.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `;
  }

  _mockExamFacts({ examDate, amount, currencyCode }) {
    const date = new Date(examDate);
    return {
      dateText: date.toLocaleDateString("en-GB", { timeZone: EXAM_TIMEZONE, weekday: "long", day: "numeric", month: "long", year: "numeric" }),
      timeText: date.toLocaleTimeString("en-US", { timeZone: EXAM_TIMEZONE, hour: "numeric", minute: "2-digit" }),
      amountText: `${currencyCode} ${Number(amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    };
  }

  async _sendMockExamEmail({ to, subject, html, text, label }) {
    const fromAddress = SMTP.FROM || `CITECH Learning Hub <${SMTP.USER || "no-reply@citech.example"}>`;

    if (!this.transporter) {
      await this.initTransporter();
    }

    if (this.transporter) {
      try {
        const info = await this.transporter.sendMail({
          from: fromAddress,
          to,
          replyTo: SMTP.USER || undefined,
          subject,
          text,
          html,
        });
        const previewUrl = nodemailer.getTestMessageUrl(info) || undefined;
        console.log(`📧 [EmailService] ${label} sent to ${to}`);
        if (previewUrl) console.log(`🔗 [Preview in Browser]: ${previewUrl}`);
        return { sent: true, messageId: info.messageId, previewUrl, isPreview: this.isEthereal };
      } catch (err) {
        console.error(`[EmailService] ❌ Failed to send ${label} to ${to}:`, err.message);
        return { sent: false, error: err.message };
      }
    }

    return { sent: false, error: "SMTP transporter not initialized" };
  }

  /**
   * Registration received for a paid mock exam. No seat is held until payment,
   * so the email carries a link back to the payment step.
   * @param {Object} params
   * @param {string} params.to
   * @param {string} params.fullName
   * @param {string} params.examTitle
   * @param {Date|string} params.examDate
   * @param {string} params.venue
   * @param {number} params.amount
   * @param {string} params.currencyCode
   * @param {string} params.reference
   * @param {string} params.payUrl
   * @returns {Promise<{ sent: boolean, messageId?: string, previewUrl?: string, error?: string }>}
   */
  async sendMockExamPaymentRequest({ to, fullName, examTitle, examDate, venue, amount, currencyCode, reference, payUrl }) {
    const { dateText, timeText, amountText } = this._mockExamFacts({ examDate, amount, currencyCode });
    const subject = `Registration received - complete your payment - ${examTitle}`;

    const html = this._mockExamEmailHtml({
      title: "Mock Exam Registration Received",
      fullName,
      introHtml: `Your registration for <strong>${escapeHtml(examTitle)}</strong> was successful. Seats are limited and are given in the order payments are received, so please complete your payment to secure your slot.`,
      boxTitle: "Your Registration",
      rows: [
        ["Exam", escapeHtml(examTitle)],
        ["Date", escapeHtml(dateText)],
        ["Time", escapeHtml(timeText)],
        ["Venue", escapeHtml(venue)],
        ["Amount due", escapeHtml(amountText), true],
        ["Reference", `<span style="font-family: monospace; font-size: 12px;">${escapeHtml(reference)}</span>`],
      ],
      button: { label: "Pay Now", url: payUrl },
      footerHtml:
        "Once your payment is confirmed you will receive a second email with your slot number. If you have already paid, please ignore this message.",
    });

    const text = `Dear ${fullName},

Your registration for ${examTitle} was successful. Seats are limited and are given in the order payments are received, so please complete your payment to secure your slot.

Exam       : ${examTitle}
Date       : ${dateText}
Time       : ${timeText}
Venue      : ${venue}
Amount due : ${amountText}
Reference  : ${reference}

Pay now: ${payUrl}

Once your payment is confirmed you will receive a second email with your slot number. If you have already paid, please ignore this message.

Regards,
CITECH Learning Hub
    `;

    return this._sendMockExamEmail({ to, subject, html, text, label: "Mock exam payment request" });
  }

  /**
   * Confirm a paid mock exam booking: the candidate's slot number, date and venue.
   * @param {Object} params
   * @param {string} params.to
   * @param {string} params.fullName
   * @param {string} params.examTitle
   * @param {number} params.slotNumber
   * @param {Date|string} params.examDate
   * @param {string} params.venue
   * @param {number} params.amount
   * @param {string} params.currencyCode
   * @param {string} params.reference
   * @returns {Promise<{ sent: boolean, messageId?: string, previewUrl?: string, error?: string }>}
   */
  async sendMockExamBookingConfirmation({ to, fullName, examTitle, slotNumber, examDate, venue, amount, currencyCode, reference, joinUrl, passUrl, onlineExam, examDurationMins, whatsappUrl }) {
    const examNote = onlineExam
      ? `This is an online exam. Open your personal page at the start time and press Start; you answer the questions there${examDurationMins ? `, and you have ${examDurationMins} minutes once you start` : ""}. Use a device with a stable connection.`
      : null;
    const { dateText, timeText, amountText } = this._mockExamFacts({ examDate, amount, currencyCode });
    const subject = `Mock Exam Booking Confirmed - Slot ${slotNumber} - ${examTitle}`;

    const html = this._mockExamEmailHtml({
      title: "Mock Exam Booking Confirmation",
      fullName,
      introHtml: `Thank you for your payment. Your seat for <strong>${escapeHtml(examTitle)}</strong> is confirmed.`,
      boxTitle: "Your Booking",
      rows: [
        ["Slot number", `#${slotNumber}`, true],
        ["Date", escapeHtml(dateText)],
        ["Time", escapeHtml(timeText)],
        ["Venue", escapeHtml(venue)],
        ["Amount paid", escapeHtml(amountText)],
        ["Reference", `<span style="font-family: monospace; font-size: 12px;">${escapeHtml(reference)}</span>`],
      ],
      // A website guest taking an online mock exam gets a personal, time-limited session page
      button: passUrl
        ? { label: "Open My Session Page", url: passUrl }
        : joinUrl
          ? { label: "Join the Mock Exam", url: joinUrl }
          : undefined,
      footerHtml: passUrl
        ? (examNote ? escapeHtml(examNote) + " " : "") + "Your personal link is yours alone: it opens this session and nothing else, and it stops working shortly after the session ends. Please do not share it. If you lose this email, open your booking page and ask for the link again."
        : joinUrl
          ? "Please keep this email: it holds your slot number and your link to join the mock exam. Do not share the link."
          : "Please arrive at the venue a little before the start time and keep this email for your records.",
      whatsappUrl,
    });

    const text = `Dear ${fullName},

Thank you for your payment. Your seat for ${examTitle} is confirmed.

Slot number : #${slotNumber}
Date        : ${dateText}
Time        : ${timeText}
Venue       : ${venue}
Amount paid : ${amountText}
Reference   : ${reference}

${passUrl ? `Open your session page: ${passUrl}\n\n` : joinUrl ? `Join the mock exam: ${joinUrl}\n\n` : ""}${whatsappUrl ? `Join the WhatsApp group: ${whatsappUrl}\n\n` : ""}${passUrl && examNote ? examNote + " " : ""}${passUrl ? "Your personal link is yours alone: it opens this session and nothing else, and it stops working shortly after the session ends. Please do not share it. If you lose this email, open your booking page and ask for the link again." : joinUrl ? "Please keep this email: it holds your slot number and your link to join the mock exam. Do not share the link." : "Please arrive at the venue a little before the start time and keep this email for your records."}

Regards,
CITECH Learning Hub
    `;

    return this._sendMockExamEmail({ to, subject, html, text, label: `Mock exam booking confirmation (slot ${slotNumber})` });
  }
  /**
   * Registration received for a paid workshop. No seat is held until payment,
   * so the email carries a link back to the payment step.
   * @param {Object} params
   * @param {string} params.to
   * @param {string} params.fullName
   * @param {string} params.workshopTitle
   * @param {Date|string} params.startsAt
   * @param {string} params.venue
   * @param {number} params.amount
   * @param {string} params.currencyCode
   * @param {string} params.reference
   * @param {string} params.payUrl
   * @returns {Promise<{ sent: boolean, messageId?: string, previewUrl?: string, error?: string }>}
   */
  async sendWorkshopPaymentRequest({ to, fullName, workshopTitle, startsAt, venue, amount, currencyCode, reference, payUrl }) {
    const { dateText, timeText, amountText } = this._mockExamFacts({ examDate: startsAt, amount, currencyCode });
    const subject = `Registration received - complete your payment - ${workshopTitle}`;

    const html = this._mockExamEmailHtml({
      title: "Workshop Registration Received",
      fullName,
      introHtml: `Your registration for <strong>${escapeHtml(workshopTitle)}</strong> was successful. Seats are limited and are given in the order payments are received, so please complete your payment to secure your seat.`,
      boxTitle: "Your Registration",
      rows: [
        ["Workshop", escapeHtml(workshopTitle)],
        ["Date", escapeHtml(dateText)],
        ["Time", escapeHtml(timeText)],
        ["Venue", escapeHtml(venue)],
        ["Amount due", escapeHtml(amountText), true],
        ["Reference", `<span style="font-family: monospace; font-size: 12px;">${escapeHtml(reference)}</span>`],
      ],
      button: { label: "Pay Now", url: payUrl },
      footerHtml:
        "Once your payment is confirmed you will receive a second email with your seat number. If you have already paid, please ignore this message.",
    });

    const text = `Dear ${fullName},

Your registration for ${workshopTitle} was successful. Seats are limited and are given in the order payments are received, so please complete your payment to secure your seat.

Workshop   : ${workshopTitle}
Date       : ${dateText}
Time       : ${timeText}
Venue      : ${venue}
Amount due : ${amountText}
Reference  : ${reference}

Pay now: ${payUrl}

Once your payment is confirmed you will receive a second email with your seat number. If you have already paid, please ignore this message.

Regards,
CITECH Learning Hub
    `;

    return this._sendMockExamEmail({ to, subject, html, text, label: "Workshop payment request" });
  }

  /**
   * Confirm a paid workshop booking: the seat number, date, venue and, for an
   * online workshop, the link to join it.
   * @param {Object} params
   * @param {string} params.to
   * @param {string} params.fullName
   * @param {string} params.workshopTitle
   * @param {number} params.slotNumber
   * @param {Date|string} params.startsAt
   * @param {string} params.venue
   * @param {number} params.amount
   * @param {string} params.currencyCode
   * @param {string} params.reference
   * @param {string|null} [params.joinUrl]
   * @returns {Promise<{ sent: boolean, messageId?: string, previewUrl?: string, error?: string }>}
   */
  async sendWorkshopBookingConfirmation({ to, fullName, workshopTitle, slotNumber, startsAt, venue, amount, currencyCode, reference, joinUrl, passUrl, whatsappUrl, login = null }) {
    const { dateText, timeText, amountText } = this._mockExamFacts({ examDate: startsAt, amount, currencyCode });
    const subject = `Workshop Booking Confirmed - Seat ${slotNumber} - ${workshopTitle}`;
    const free = Number(amount) === 0;
    // Their LMS login: the workshop, its link and the courses on offer are in the student portal
    const loginRows = login
      ? [
          ["LMS login", escapeHtml(login.email)],
          ...(login.password ? [["Password", `<span style="font-family: monospace;">${escapeHtml(login.password)}</span>`, true]] : []),
        ]
      : [];
    const loginText = login
      ? `\nYour LMS login: ${login.url}\nEmail    : ${login.email}${login.password ? `\nPassword : ${login.password} (please change it after signing in)` : "\n(use your existing password)"}\n`
      : "";

    const html = this._mockExamEmailHtml({
      title: "Workshop Booking Confirmation",
      fullName,
      introHtml: `${free ? "Thank you for registering." : "Thank you for your payment."} Your seat for <strong>${escapeHtml(workshopTitle)}</strong> is confirmed.${login ? " You can also sign in to the CITECH LMS to see your workshop and our courses." : ""}`,
      boxTitle: "Your Booking",
      rows: [
        ["Seat number", `#${slotNumber}`, true],
        ["Date", escapeHtml(dateText)],
        ["Time", escapeHtml(timeText)],
        ["Venue", escapeHtml(venue)],
        ...(free ? [] : [["Amount paid", escapeHtml(amountText)]]),
        ["Reference", `<span style="font-family: monospace; font-size: 12px;">${escapeHtml(reference)}</span>`],
        ...loginRows,
      ],
      // A website guest gets a personal, time-limited session page; an LMS student joins directly
      button: passUrl
        ? { label: "Open My Session Page", url: passUrl }
        : joinUrl
          ? { label: "Join the Workshop", url: joinUrl }
          : undefined,
      footerHtml: passUrl
        ? "Your personal link is yours alone: it opens this session and nothing else, and it stops working shortly after the session ends. Please do not share it. If you lose this email, open your booking page and ask for the link again."
        : joinUrl
          ? "Please keep this email: it holds your seat number and your personal link to join the workshop. Do not share the link."
          : "Please arrive a little before the start time and keep this email for your records.",
      whatsappUrl,
    });

    const text = `Dear ${fullName},

${free ? "Thank you for registering." : "Thank you for your payment."} Your seat for ${workshopTitle} is confirmed.

Seat number : #${slotNumber}
Date        : ${dateText}
Time        : ${timeText}
Venue       : ${venue}
${free ? "" : `Amount paid : ${amountText}\n`}Reference   : ${reference}
${loginText}${passUrl ? `\nOpen your session page: ${passUrl}\n` : joinUrl ? `\nJoin the workshop: ${joinUrl}\n` : ""}${this._whatsappText(whatsappUrl)}
${passUrl ? "Your personal link is yours alone: it opens this session and nothing else, and it stops working shortly after the session ends. Please do not share it. If you lose this email, open your booking page and ask for the link again." : joinUrl ? "Please keep this email: it holds your seat number and your personal link to join the workshop. Do not share the link." : "Please arrive a little before the start time and keep this email for your records."}

Regards,
CITECH Learning Hub
    `;

    return this._sendMockExamEmail({ to, subject, html, text, label: `Workshop booking confirmation (seat ${slotNumber})` });
  }

  /**
   * The result of an online mock exam, sent when a candidate hands in. Their session link stops
   * working after the exam, so this is their record of the score.
   */
  async sendMockExamResult({ to, fullName, examTitle, score, totalMarks, percentage, passMarkPercent, passed }) {
    const subject = `Your result - ${examTitle}`;
    const scoreText = `${score} / ${totalMarks} (${percentage}%)`;
    const verdict = passed === null || passed === undefined ? null : passed ? "Passed" : "Not passed";
    const rows = [
      ["Score", escapeHtml(scoreText), true],
      ...(verdict ? [["Result", escapeHtml(verdict + (passMarkPercent ? ` (pass mark ${passMarkPercent}%)` : ""))]] : []),
    ];
    const html = this._mockExamEmailHtml({
      title: "Online Mock Exam Result",
      fullName,
      introHtml: `Thank you for sitting <strong>${escapeHtml(examTitle)}</strong>. Here is your result.`,
      boxTitle: "Your Result",
      rows,
      footerHtml: "Please keep this email for your records: your exam link stops working shortly after the exam ends.",
    });
    const text = `Dear ${fullName},

Thank you for sitting ${examTitle}. Here is your result.

Score  : ${scoreText}${verdict ? `\nResult : ${verdict}${passMarkPercent ? ` (pass mark ${passMarkPercent}%)` : ""}` : ""}

Please keep this email for your records: your exam link stops working shortly after the exam ends.

Regards,
CITECH Learning Hub
    `;
    return this._sendMockExamEmail({ to, subject, html, text, label: "Online mock exam result" });
  }

  /**
   * Course registration received on the website: no place is held until it is
   * paid, so the email carries a link back to the payment step.
   * @param {Object} params
   * @param {string} params.to
   * @param {string} params.fullName
   * @param {string} params.courseLabel - Course name with the chosen study option
   * @param {number} params.amount
   * @param {string} params.currencyCode
   * @param {string} params.reference
   * @param {string} params.payUrl
   * @returns {Promise<{ sent: boolean, error?: string }>}
   */
  async sendCourseRegistrationPaymentRequest({ to, fullName, courseLabel, amount, currencyCode, reference, payUrl }) {
    const { amountText } = this._mockExamFacts({ examDate: new Date(), amount, currencyCode });
    const subject = `Registration Received - ${courseLabel} (CITECH Learning Hub)`;

    const html = this._mockExamEmailHtml({
      title: "Course Registration Received",
      fullName,
      introHtml: `Your registration for <strong>${escapeHtml(courseLabel)}</strong> was received. Please complete your payment to confirm your place; your LMS access is set up as soon as it is received.`,
      boxTitle: "Your Registration",
      rows: [
        ["Course", escapeHtml(courseLabel)],
        ["Amount due", escapeHtml(amountText), true],
        ["Reference", `<span style="font-family: monospace; font-size: 12px;">${escapeHtml(reference)}</span>`],
      ],
      button: { label: "Pay Now", url: payUrl },
      footerHtml: "If you have already paid, please ignore this message.",
    });

    const text = `Dear ${fullName},

Your registration for ${courseLabel} was received. Please complete your payment to confirm your place; your LMS access is set up as soon as it is received.

Course     : ${courseLabel}
Amount due : ${amountText}
Reference  : ${reference}

Pay now: ${payUrl}

If you have already paid, please ignore this message.

Regards,
CITECH Learning Hub
    `;

    return this._sendMockExamEmail({ to, subject, html, text, label: "Course registration payment request" });
  }

  /**
   * Payment received from a candidate who already has an LMS account: the course
   * was added to it, and they keep signing in as before.
   * @param {Object} params
   * @param {string} params.to
   * @param {string} params.fullName
   * @param {string} params.courseLabel
   * @param {string|null} params.batchName
   * @param {number} params.amount
   * @param {string} params.currencyCode
   * @param {string} params.reference
   * @param {string} params.loginUrl
   */
  async sendCourseRegistrationConfirmation({ to, fullName, courseLabel, batchName, amount, currencyCode, reference, loginUrl, whatsappUrl }) {
    const { amountText } = this._mockExamFacts({ examDate: new Date(), amount, currencyCode });
    const subject = `Payment Received - ${courseLabel} (CITECH Learning Hub)`;

    const rows = [
      ["Course", escapeHtml(courseLabel)],
      ...(batchName ? [["Batch", escapeHtml(batchName)]] : []),
      ["Amount paid", escapeHtml(amountText), true],
      ["Reference", `<span style="font-family: monospace; font-size: 12px;">${escapeHtml(reference)}</span>`],
    ];
    const html = this._mockExamEmailHtml({
      title: "Course Payment Confirmation",
      fullName,
      introHtml: `Thank you for your payment. <strong>${escapeHtml(courseLabel)}</strong> has been added to your existing LMS account. Sign in with your usual email and password.`,
      boxTitle: "Your Enrollment",
      rows,
      button: { label: "Sign in to the LMS", url: loginUrl },
      footerHtml: batchName
        ? "Your course materials and schedule are available in the LMS."
        : "Our team will assign you to a batch shortly; you will see the course in the LMS once that is done.",
      whatsappUrl,
    });

    const text = `Dear ${fullName},

Thank you for your payment. ${courseLabel} has been added to your existing LMS account. Sign in with your usual email and password.

Course      : ${courseLabel}${batchName ? `\nBatch       : ${batchName}` : ""}
Amount paid : ${amountText}
Reference   : ${reference}

Sign in: ${loginUrl}
${this._whatsappText(whatsappUrl)}
Regards,
CITECH Learning Hub
    `;

    return this._sendMockExamEmail({ to, subject, html, text, label: "Course payment confirmation" });
  }

  /**
   * Tell the institute that a website course payment came in, and whether the
   * student still needs to be placed in a batch by hand.
   * @param {Object} params
   * @param {string} params.to
   * @param {string} params.candidate - Name and email
   * @param {string} params.courseLabel
   * @param {number} params.amount
   * @param {string} params.currencyCode
   * @param {string} params.reference
   * @param {string|null} params.studentCode
   * @param {string|null} params.batchName
   * @param {string|null} params.needsAttention
   */
  async sendCourseRegistrationAdminNotice({ to, candidate, courseLabel, amount, currencyCode, reference, studentCode, batchName, needsAttention }) {
    const { amountText } = this._mockExamFacts({ examDate: new Date(), amount, currencyCode });
    const subject = `${needsAttention ? "ACTION NEEDED - " : ""}Website payment received - ${courseLabel} (${amountText})`;

    const html = this._mockExamEmailHtml({
      title: "Website Course Payment",
      fullName: "Admin",
      introHtml: needsAttention
        ? `A course payment was received, but the student could not be enrolled automatically: <strong>${escapeHtml(needsAttention)}</strong>`
        : "A course payment was received and the student was enrolled automatically.",
      boxTitle: "Payment",
      rows: [
        ["Candidate", escapeHtml(candidate)],
        ["Course", escapeHtml(courseLabel)],
        ["Amount", escapeHtml(amountText), true],
        ["Student code", escapeHtml(studentCode || "—")],
        ["Batch", escapeHtml(batchName || "Not assigned")],
        ["Reference", `<span style="font-family: monospace; font-size: 12px;">${escapeHtml(reference)}</span>`],
      ],
      footerHtml: "Website registrations are listed under GET /api/admin/course-registrations.",
    });

    const text = `${needsAttention ? `ACTION NEEDED: ${needsAttention}\n\n` : ""}Candidate    : ${candidate}
Course       : ${courseLabel}
Amount       : ${amountText}
Student code : ${studentCode || "-"}
Batch        : ${batchName || "Not assigned"}
Reference    : ${reference}
`;

    return this._sendMockExamEmail({ to, subject, html, text, label: "Course payment admin notice" });
  }

  /**
   * The WhatsApp group invite of a batch, workshop or mock exam, sent to someone already registered.
   * @param {Object} params
   * @param {string} params.to
   * @param {string} params.fullName
   * @param {string} params.groupLabel - e.g. "Batch 12" or the workshop title
   * @param {string} params.whatsappUrl
   */
  async sendWhatsappGroupInvite({ to, fullName, groupLabel, whatsappUrl }) {
    const subject = `Join the WhatsApp group - ${groupLabel}`;
    const html = this._mockExamEmailHtml({
      title: "WhatsApp Group Invitation",
      fullName,
      introHtml: `You are registered for <strong>${escapeHtml(groupLabel)}</strong>. Please join its WhatsApp group: announcements and updates are shared there.`,
      boxTitle: "Registered for",
      rows: [["Name", escapeHtml(groupLabel), true]],
      button: { label: "Join the WhatsApp Group", url: whatsappUrl },
      footerHtml: "If the button does not work, copy this link into your browser: " + escapeHtml(whatsappUrl),
    });
    const text = `Dear ${fullName},

You are registered for ${groupLabel}. Please join its WhatsApp group: announcements and updates are shared there.

Join the WhatsApp group: ${whatsappUrl}

Regards,
CITECH Learning Hub
    `;
    return this._sendMockExamEmail({ to, subject, html, text, label: "WhatsApp group invitation" });
  }

  /**
   * A new lecturer account: the lecturer opens the link and sets their own password.
   * The link carries a one-time temporary password, the same way the student welcome email does;
   * the login page then asks for a new password before going any further.
   * @param {Object} params
   * @param {string} params.to
   * @param {string} params.fullName
   * @param {string} params.initialPassword - one-time password, replaced on first sign-in
   * @param {boolean} [params.resent] - the admin sent a fresh link to an existing lecturer
   */
  async sendLecturerSetPasswordEmail({ to, fullName, initialPassword, resent = false }) {
    const query = new URLSearchParams({ email: to, initial: initialPassword }).toString();
    const setPasswordUrl = `${FRONTEND_URL.replace(/\/$/, "")}/login?${query}`;
    const subject = resent ? "Set your CITECH Learning Hub password" : "Your CITECH Learning Hub lecturer account";
    const intro = resent
      ? "Here is a new link to set the password for your lecturer account. Any earlier link no longer works."
      : "A lecturer account has been created for you on the CITECH Learning Hub LMS. Open the link below and choose your own password to get started.";
    const html = this._mockExamEmailHtml({
      title: resent ? "Set Your Password" : "Welcome to CITECH Learning Hub",
      fullName,
      introHtml: escapeHtml(intro),
      boxTitle: "Your account",
      rows: [
        ["Sign-in email", escapeHtml(to), true],
        ["Role", "Lecturer"],
      ],
      button: { label: "Set My Password", url: setPasswordUrl },
      footerHtml:
        "After you set your password you can sign in any time with your email and that password. " +
        "If the button does not work, copy this link into your browser: " +
        escapeHtml(setPasswordUrl),
    });
    const text = `Dear ${fullName},

${intro}

Set your password: ${setPasswordUrl}

Your sign-in email is ${to}. After you set your password, sign in with your email and that password.

Regards,
CITECH Learning Hub
    `;
    return this._sendMockExamEmail({ to, subject, html, text, label: "Lecturer set-password email" });
  }

  /**
   * An announcement from the institute, sent to the student's inbox as well as the portal.
   * @param {Object} params
   * @param {string} params.to
   * @param {string} params.fullName
   * @param {string} params.title
   * @param {string} params.message - Plain text; line breaks are kept
   * @param {Array<{label: string, url: string}>} [params.links]
   * @param {number} [params.fileCount] - Attached files, which are opened in the portal
   * @param {string} [params.portalUrl]
   */
  async sendAnnouncementEmail({ to, fullName, title, message, links = [], fileCount = 0, portalUrl }) {
    const bodyHtml = escapeHtml(message).replace(/\r?\n/g, "<br>");
    const linkHtml = links.length
      ? `<p style="margin: 18px 0 0 0; font-size: 13px; color: #475569;">${links
          .map((l) => `<a href="${escapeHtml(l.url)}" target="_blank" style="color: #1d4ed8; font-weight: 600;">${escapeHtml(l.label || l.url)}</a>`)
          .join("<br>")}</p>`
      : "";
    const fileHtml = fileCount
      ? `<p style="margin: 14px 0 0 0; font-size: 13px; color: #475569;">${fileCount} attached file${fileCount === 1 ? "" : "s"} can be opened in the student portal.</p>`
      : "";
    const buttonHtml = portalUrl
      ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin: 26px auto 0 auto;"><tr><td style="border-radius: 10px; background-color: #1d4ed8;"><a href="${escapeHtml(portalUrl)}" target="_blank" style="display: inline-block; padding: 12px 28px; font-size: 14px; font-weight: 700; color: #ffffff; text-decoration: none;">Open the Student Portal</a></td></tr></table>`
      : "";

    const html = `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(title)}</title></head>
<body style="margin: 0; padding: 0; background-color: #f5f8ff; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f5f8ff; padding: 40px 15px;">
    <tr><td align="center">
      <table role="presentation" width="100%" style="max-width: 580px; background-color: #ffffff; border-radius: 18px; border: 1px solid #e2e8f0; overflow: hidden;" cellspacing="0" cellpadding="0">
        <tr><td style="background: linear-gradient(135deg, #1d4ed8 0%, #1e3a8a 100%); padding: 28px 30px; text-align: center;">
          <h1 style="color: #ffffff; font-size: 22px; font-weight: 700; margin: 0;">CITECH Learning Hub</h1>
          <p style="color: #dbeafe; font-size: 13px; margin: 6px 0 0 0; font-weight: 500;">Announcement</p>
        </td></tr>
        <tr><td style="padding: 34px 32px 30px 32px;">
          <p style="color: #64748b; font-size: 13px; margin: 0 0 6px 0;">Dear ${escapeHtml(fullName)},</p>
          <h2 style="color: #0f172a; font-size: 20px; font-weight: 700; margin: 0 0 16px 0;">${escapeHtml(title)}</h2>
          <div style="color: #334155; font-size: 14px; line-height: 1.7;">${bodyHtml}</div>${linkHtml}${fileHtml}${buttonHtml}
        </td></tr>
        <tr><td style="background-color: #f8fafc; border-top: 1px solid #f1f5f9; padding: 18px 30px; text-align: center;">
          <p style="color: #94a3b8; font-size: 11px; margin: 0;">You receive this because you are a student of CITECH Learning Hub. Reply to this email if you have any questions.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>
    `;
    const text = `Dear ${fullName},

${title}

${message}
${links.length ? "\n" + links.map((l) => `${l.label || "Link"}: ${l.url}`).join("\n") + "\n" : ""}${fileCount ? `\n${fileCount} attached file(s) can be opened in the student portal.\n` : ""}${portalUrl ? `\nStudent portal: ${portalUrl}\n` : ""}
Regards,
CITECH Learning Hub
    `;
    return this._sendMockExamEmail({ to, subject: title, html, text, label: "Announcement" });
  }
}

module.exports = new EmailService();
