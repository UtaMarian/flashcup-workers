const { getGameSettings, updateGameSettings } = require("../services/settingsService");
const { getDashboardStats } = require("../services/statsService");
const prisma = require("../config/db");

// GET /api/admin/settings
async function getSettings(req, res, next) {
  try {
    const settings = await getGameSettings();
    res.json({ settings });
  } catch (err) {
    next(err);
  }
}

// PATCH /api/admin/settings
async function patchSettings(req, res, next) {
  try {
    const settings = await updateGameSettings(req.body || {});
    res.json({ settings });
  } catch (err) {
    next(err);
  }
}

// GET /api/admin/stats?days=30   (admin only) — the stats dashboard.
async function getStats(req, res, next) {
  try {
    const days = Math.max(7, Math.min(90, Number(req.query.days) || 30));
    res.json(await getDashboardStats(days));
  } catch (err) {
    next(err);
  }
}

// POST /api/admin/email-test   { to? } — sends a test email (default: the admin) and
// returns the exact provider error, so delivery problems are visible without logs.
async function testEmail(req, res, next) {
  try {
    const { sendMail, mailerInfo } = require("../utils/mailer");
    const to = String(req.body?.to || req.user.email || "").trim();
    if (!/^[^@s]+@[^@s]+.[^@s]+$/.test(to)) return res.status(400).json({ error: "Adresă de email invalidă." });
    const info = mailerInfo();
    const started = Date.now();
    try {
      const { delivered } = await sendMail({
        to,
        subject: "Flash Cup — email de test",
        text: "Dacă ai primit acest mesaj, trimiterea de email-uri din Flash Cup funcționează.",
        html: "<p>Dacă ai primit acest mesaj, trimiterea de email-uri din <b>Flash Cup</b> funcționează.</p>",
      });
      res.json({ ok: delivered, to, ms: Date.now() - started, info, error: delivered ? null : "Email neconfigurat: setează RESEND_API_KEY (sau SMTP_HOST + SMTP_PORT)." });
    } catch (err) {
      res.json({ ok: false, to, ms: Date.now() - started, info, error: String(err.message || err).slice(0, 500) });
    }
  } catch (err) { next(err); }
}

// GET /api/admin/system-status — backend (+ DB ping) and worker health.
// The worker is checked with a plain GET on WORKER_URL (its health endpoint).
// Accepts a bare FQDN ("flashcup-workers.onrender.com") or a full URL.
const STARTED_AT = new Date();
function workerUrl() {
  const raw = String(process.env.WORKER_URL || "").trim();
  if (!raw) return null;
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
}
async function systemStatus(req, res, next) {
  try {
    const t0 = Date.now();
    let db;
    try {
      await prisma.$queryRaw`SELECT 1`;
      db = { ok: true, ms: Date.now() - t0 };
    } catch (err) {
      db = { ok: false, ms: Date.now() - t0, error: String(err.message || err).slice(0, 200) };
    }
    const backend = {
      ok: db.ok,
      uptimeSec: Math.round(process.uptime()),
      startedAt: STARTED_AT,
      node: process.version,
      env: process.env.NODE_ENV || "development",
      db,
    };

    const url = workerUrl();
    let worker = { configured: false };
    if (url) {
      const w0 = Date.now();
      try {
        // Generous timeout: a sleeping free-tier instance can take ~30s to wake.
        const r = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { "User-Agent": "flashcup-admin-status" } });
        let body = null;
        try { body = await r.json(); } catch { /* non-JSON health page */ }
        worker = {
          configured: true,
          host: new URL(url).host,
          ok: r.ok && (!body || body.status === "ok"),
          status: r.status,
          ms: Date.now() - w0,
          uptimeSec: body?.uptimeSec ?? null,
        };
      } catch (err) {
        worker = {
          configured: true,
          host: (() => { try { return new URL(url).host; } catch { return url; } })(),
          ok: false,
          ms: Date.now() - w0,
          error: err.name === "TimeoutError" ? "Nu a răspuns în 30s (poate e oprit sau „adormit” pe planul gratuit)"
            : ({ ECONNREFUSED: "Conexiune refuzată — serviciul nu ascultă", ENOTFOUND: "Host inexistent — verifică WORKER_URL", EAI_AGAIN: "Host inexistent — verifică WORKER_URL", ECONNRESET: "Conexiune întreruptă" }[err.cause?.code])
            || String(err.cause?.message || err.message || err).slice(0, 200),
        };
      }
    }
    res.json({ backend, worker, checkedAt: new Date() });
  } catch (err) { next(err); }
}

module.exports = {
  systemStatus,
  testEmail, getSettings, patchSettings, getStats };
