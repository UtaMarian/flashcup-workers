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

module.exports = { getSettings, patchSettings, getStats };
