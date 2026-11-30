// Outgoing email. Two transports, picked from the environment:
//
// 1) Resend HTTP API (preferred) — set RESEND_API_KEY. Sends over HTTPS
//    (port 443), so it works on hosts that block outbound SMTP. Render's FREE
//    web services block ports 25/465/587 since Sept 2025 → SMTP times out there.
//
//      RESEND_API_KEY=re_...
//      MAIL_FROM="Flash Cup <no-reply@yourdomain.com>"   # domain verified in Resend
//
// 2) SMTP via Nodemailer — any provider (Resend, Gmail, SendGrid, Brevo, SES…):
//
//      SMTP_HOST=smtp.resend.com
//      SMTP_PORT=465               # Resend also listens on 2465 (SSL) / 2587 (STARTTLS)
//      SMTP_SECURE=true            # true for 465 / 2465
//      SMTP_USER=resend            # optional — omit for an auth-less relay (Mailpit locally)
//      SMTP_PASS=re_...
//
// Shared, optional:
//      MAIL_REPLY_TO=support@yourdomain.com   # where user replies land
//      SMTP_RATE_LIMIT=8                      # max emails/second (Resend default limit: 10/s per team)
//
// With neither configured, emails are printed to the console and sendMail
// still resolves with { delivered: false }.

const nodemailer = require("nodemailer");

const {
  RESEND_API_KEY,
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
const useResendApi = !!RESEND_API_KEY;
const smtpConfigured = !!(SMTP_HOST && SMTP_PORT);
const provider = useResendApi ? "resend-api" : smtpConfigured ? "smtp" : "none";

let transporter = null;
if (!useResendApi && smtpConfigured) {
  transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT),
    secure: String(SMTP_SECURE).toLowerCase() === "true" || [465, 2465].includes(Number(SMTP_PORT)),
    auth: SMTP_USER && SMTP_PASS ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
    // Reuse a few SMTP connections instead of a handshake per message —
    // matters for bulk sends (season announcements).
    pool: true,
    maxConnections: rateLimit ? Math.min(3, rateLimit) : 3,
    // Fail fast (instead of hanging ~2 min) when the host blocks SMTP.
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    // Throttle bulk sends to the provider limit instead of getting 429s mid-batch.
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

// Simple start-time spacing for the HTTP transport: at most `rateLimit`
// requests begin per second (Nodemailer's pool does this for SMTP itself).
let nextSlot = 0;
async function throttle() {
  if (!rateLimit) return;
  const gap = 1000 / rateLimit;
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + gap;
  if (at > now) await new Promise(r => setTimeout(r, at - now));
}

async function sendViaResend({ to, subject, text, html, replyTo }) {
  await throttle();
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: FROM,
      to: [to],
      subject,
      text,
      html,
      ...(replyTo || MAIL_REPLY_TO ? { reply_to: replyTo || MAIL_REPLY_TO } : {}),
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    let detail = "";
    try { const j = await res.json(); detail = j.message || j.error || JSON.stringify(j); } catch { /* not JSON */ }
    throw new Error(`Resend ${res.status}: ${detail || res.statusText}`);
  }
}

/** @returns {Promise<{ delivered: boolean }>} */
async function sendMail({ to, subject, text, html, replyTo }) {
  if (useResendApi) {
    await sendViaResend({ to, subject, text, html, replyTo });
    return { delivered: true };
  }
  if (!transporter) {
    console.log(
      `\n[mailer] Email neconfigurat (nici RESEND_API_KEY, nici SMTP) — email NEtrimis.\n  Către: ${to}\n  Subiect: ${subject}\n  ${text}\n`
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

/** For the admin "test email" button — which transport is active (no secrets). */
function mailerInfo() {
  return {
    provider,
    from: FROM,
    replyTo: MAIL_REPLY_TO || null,
    smtp: provider === "smtp" ? { host: SMTP_HOST, port: Number(SMTP_PORT), auth: !!(SMTP_USER && SMTP_PASS) } : null,
    rateLimit: rateLimit || null,
  };
}

// `smtpConfigured` keeps its historical meaning for callers: "real email delivery is set up".
module.exports = { sendMail, sendBulk, escapeHtml, smtpConfigured: provider !== "none", mailerInfo };
