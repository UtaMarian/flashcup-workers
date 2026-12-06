// Admin → Piramidă: the league pyramid (countries → divisions → clubs). All
// writes are refused outside the off-season (pyramidService.assertEditable).
const pyramid = require("../services/pyramidService");
const seasonService = require("../services/seasonService");
const seasonEmail = require("../utils/seasonEmail");

const wrap = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (err) { next(err); }
};

// GET /api/pyramid
const getOverview = wrap(async (req, res) => {
  res.json(await pyramid.getOverview());
});

// POST /api/pyramid/divisions
const createDivision = wrap(async (req, res) => {
  res.status(201).json({ division: await pyramid.createDivision(req.body || {}) });
});

// PATCH /api/pyramid/divisions/:id
const updateDivision = wrap(async (req, res) => {
  res.json({ division: await pyramid.updateDivision(req.params.id, req.body || {}) });
});

// DELETE /api/pyramid/divisions/:id
const deleteDivision = wrap(async (req, res) => {
  res.json(await pyramid.deleteDivision(req.params.id));
});

// POST /api/pyramid/divisions/:id/teams   { teams: [{ name, city?, colorHex?, colorHex2? }] }
const createTeams = wrap(async (req, res) => {
  res.status(201).json({ teams: await pyramid.createTeams(req.params.id, req.body?.teams) });
});

// PATCH /api/pyramid/teams/:id   { divisionId | null }
const moveTeam = wrap(async (req, res) => {
  res.json({ team: await pyramid.moveTeam(req.params.id, req.body?.divisionId || null) });
});

// POST /api/pyramid/start-season — builds and starts the next season.
const startSeason = wrap(async (req, res) => {
  const result = await seasonService.startNewSeason();
  // Announce the new season by email in the background.
  const emailsQueued = await seasonEmail.countRecipients();
  seasonEmail.notifyNewSeason(result);
  res.json({ ...result, emailsQueued });
});

module.exports = { getOverview, createDivision, updateDivision, deleteDivision, createTeams, moveTeam, startSeason };
