const { getGameSettings, updateGameSettings } = require("../services/settingsService");
const { getDashboardStats } = require("../services/statsService");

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

module.exports = {
  testEmail, getSettings, patchSettings, getStats };
