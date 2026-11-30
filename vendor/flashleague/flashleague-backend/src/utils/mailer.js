// Thin wrapper around Nodemailer.
//
// Configure an SMTP provider through the environment (any provider works —
// Gmail, Resend, SendGrid, Mailgun, Brevo, Amazon SES, …):
//
//   SMTP_HOST=smtp.example.com
//   SMTP_PORT=587
//   SMTP_SECURE=false          # true for port 465
//   SMTP_USER=apikey-or-login  # optional — omit for an auth-less relay (e.g. Mailpit in local Docker)
//   SMTP_PASS=secret
//   MAIL_FROM="Flash Cup <no-reply@yourdomain.com>"
//
// When SMTP is NOT configured, emails are printed to the server console instead
// (handy for local development) and `sendMail` still resolves.

const nodemailer = require("nodemailer");

const {
  SMTP_HOST,
  SMTP_PORT,
  SMTP_SECURE,
  SMTP_USER,
  SMTP_PASS,
  MAIL_FROM,
} = process.env;

const smtpConfigured = !!(SMTP_HOST && SMTP_PORT);

let transporter = null;
if (smtpConfigured) {
  transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT),
    secure: String(SMTP_SECURE).toLowerCase() === "true" || Number(SMTP_PORT) === 465,
    auth: SMTP_USER && SMTP_PASS ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
    // Reuse a few SMTP connections instead of a handshake per message —
    // matters for bulk sends (season announcements).
    pool: true,
    maxConnections: 3,
  });
}

const FROM = MAIL_FROM || "Flash Cup <no-reply@flashcup.local>";

/** Escapes user-controlled text before interpolating it into an HTML email. */
function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** @returns {Promise<{ delivered: boolean }>} */
async function sendMail({ to, subject, text, html, replyTo }) {
  if (!transporter) {
    console.log(
      `\n[mailer] SMTP neconfigurat — email NEtrimis.\n  Către: ${to}\n  Subiect: ${subject}\n  ${text}\n`
    );
    return { delivered: false };
  }
  await transporter.sendMail({ from: FROM, to, subject, text, html, replyTo });
  return { delivered: true };
}

/**
 * Sends one personalised email per recipient with bounded concurrency.
 * `build(recipient)` returns { to, subject, text, html }. Never throws — each
 * failure is counted and logged so one bad address can't abort the batch.
 * @returns {Promise<{ total: number, delivered: number, failed: number }>}
 */
async function sendBulk(recipients, build, { concurrency = 5, logger = console } = {}) {
  let delivered = 0;
  let failed = 0;
  let next = 0;

  async function workerLoop() {
    while (next < recipients.length) {
      const r = recipients[next++];
      try {
        const res = await sendMail(build(r));
        if (res.delivered) delivered++;
      } catch (err) {
        failed++;
        logger.error?.({ err: err.message, to: r.email }, "[mailer] bulk send failed");
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, recipients.length) }, workerLoop));
  return { total: recipients.length, delivered, failed };
}

module.exports = { sendMail, sendBulk, escapeHtml, smtpConfigured };
