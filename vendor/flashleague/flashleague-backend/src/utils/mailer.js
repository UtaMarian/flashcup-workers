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
//   MAIL_REPLY_TO=support@yourdomain.com   # optional — where user replies land
//   SMTP_RATE_LIMIT=2          # optional — max emails/second (Resend default limit is 2/s)
//
// Resend over SMTP: SMTP_HOST=smtp.resend.com, SMTP_PORT=465, SMTP_SECURE=true,
// SMTP_USER=resend, SMTP_PASS=<Resend API key>, MAIL_FROM on a verified domain.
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
  MAIL_REPLY_TO,
  SMTP_RATE_LIMIT,
} = process.env;

const rateLimit = Math.trunc(Number(SMTP_RATE_LIMIT)) || 0;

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
    maxConnections: rateLimit ? Math.min(3, rateLimit) : 3,
    // Throttle bulk sends to the provider limit (e.g. Resend 2/s) instead of
    // getting 429s mid-batch.
    ...(rateLimit ? { rateDelta: 1000, rateLimit } : {}),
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
  await transporter.sendMail({ from: FROM, to, subject, text, html, replyTo: replyTo || MAIL_REPLY_TO || undefined });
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
