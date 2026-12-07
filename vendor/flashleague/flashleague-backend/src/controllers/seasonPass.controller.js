const seasonPass = require("../services/seasonPassService");
const { levelFromTotalXp } = require("../utils/xp");

function publicUser(user) {
  const { passwordHash, ...rest } = user;
  return rest;
}

const fail = (res, next) => (err) => {
  if (err.status) return res.status(err.status).json({ error: err.message });
  return next(err);
};

// GET /api/season-pass/me — the current pass with the caller's progress.
async function getMine(req, res, next) {
  try {
    res.json(await seasonPass.getMyPass(req.user));
  } catch (err) { fail(res, next)(err); }
}

// POST /api/season-pass/:passId/claim — body { levels: [n, …] } or { all: true }.
async function claim(req, res, next) {
  try {
    const { levels, all } = req.body || {};
    let which;
    if (all) which = "all";
    else if (Array.isArray(levels) && levels.length && levels.length <= seasonPass.LEVEL_COUNT) which = levels;
    else return res.status(400).json({ error: "Alege nivelul de colectat." });

    const out = await seasonPass.claimLevels(req.user, req.params.passId, which);
    res.json({ levels: out.levels, reward: out.reward, user: publicUser(out.user), progression: levelFromTotalXp(out.user.xp) });
  } catch (err) { fail(res, next)(err); }
}

// --- admin ---

// GET /api/admin/season-pass
async function adminGet(req, res, next) {
  try {
    res.json(await seasonPass.adminOverview());
  } catch (err) { fail(res, next)(err); }
}

// PUT /api/admin/season-pass/template — body { levels: [{ level, cash, tokens, energy }] }
async function adminSaveTemplate(req, res, next) {
  try {
    const levels = await seasonPass.saveTemplate(req.body?.levels);
    res.json({ levels });
  } catch (err) { fail(res, next)(err); }
}

// DELETE /api/admin/season-pass/template — back to the built-in rewards.
async function adminResetTemplate(req, res, next) {
  try {
    res.json({ levels: await seasonPass.resetTemplate() });
  } catch (err) { fail(res, next)(err); }
}

// POST /api/admin/season-pass/launch — pass for the ACTIVE season, if it has none.
async function adminLaunch(req, res, next) {
  try {
    const pass = await seasonPass.launchCurrentPass();
    res.json({ pass: { id: pass.id, seasonNumber: pass.seasonNumber } });
  } catch (err) { fail(res, next)(err); }
}

module.exports = { getMine, claim, adminGet, adminSaveTemplate, adminResetTemplate, adminLaunch };
