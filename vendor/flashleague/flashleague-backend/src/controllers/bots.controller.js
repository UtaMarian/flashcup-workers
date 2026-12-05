// Admin → Boți. Squad-filler bots are managed only here (see services/botService.js).
const botService = require("../services/botService");

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
};

// GET /api/admin/bots?teamId=<id>|none
const listBots = handle(async (req, res) => {
  res.json(await botService.listBots({ teamId: req.query.teamId || null }));
});

// POST /api/admin/bots   { teamId?, position?, nationality?, firstName?, lastName?, count? }
const createBots = handle(async (req, res) => {
  const { teamId, position, nationality, firstName, lastName, count } = req.body || {};
  const bots = await botService.createBots({
    teamId: teamId || null, position: position || null, nationality: nationality || null,
    firstName: firstName || null, lastName: lastName || null, count,
  });
  res.status(201).json({ bots });
});

// POST /api/admin/bots/fill-teams — 11 bots (4-4-2) for every team under 11 active players.
const fillTeams = handle(async (req, res) => {
  const teams = await botService.fillIncompleteTeams();
  res.json({ teams, added: teams.reduce((s, t) => s + t.added, 0) });
});

// PATCH /api/admin/bots/:id/team   { teamId: string | null }
const assignTeam = handle(async (req, res) => {
  res.json({ bot: await botService.assignBotTeam(req.params.id, req.body?.teamId || null) });
});

// DELETE /api/admin/bots/unassigned — removes every bot without a team from the database.
const deleteUnassigned = handle(async (req, res) => {
  res.json({ deleted: await botService.deleteUnassignedBots() });
});

module.exports = { listBots, createBots, fillTeams, assignTeam, deleteUnassigned };
