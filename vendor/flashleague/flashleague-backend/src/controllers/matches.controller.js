const prisma = require("../config/db");
const { simulateAndPersistMatch } = require("../services/matchService");
const { multiplierFor, getActiveEvent } = require("../services/eventsService");
const { totalLevel } = require("../utils/matchSim");
const { traitList } = require("../utils/traits");
const { bumpMissions } = require("../services/missionsService");
const { trackFeature, trackEconomy } = require("../services/analyticsService");

const ICON_INFLUENCE_MULT = 1.2; // the ICON trait: the crowd answers this player's choreographies louder

// Sticker keys accepted for choreography cells — kept in sync with the
// sprite map in frontend/src/ui.jsx (STICKERS).
const STICKER_KEYS = new Set(["cake", "trophy", "ultras", "ball", "flame", "flare", "scarf", "confetti"]);
const CELL_COST = { color: 10, letter: 30, number: 30, sticker: 100 };
// Every choreography also costs a flat 1 token, no matter how many rows/cells.
const CHOREOGRAPHY_TOKEN_COST = 1;
const MAX_ROWS = 10;
const FIXED_COLS = 10;
const CHOREO_AUTHOR_SELECT = { id: true, firstName: true, lastName: true, level: true, nationality: true };

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

/** The already-stored result for an idempotent choreography retry, or null. */
async function findReplay(authorId, clientRequestId) {
  const choreography = await prisma.choreography.findUnique({
    where: { authorId_clientRequestId: { authorId, clientRequestId } },
    include: { author: { select: CHOREO_AUTHOR_SELECT } },
  });
  if (!choreography) return null;
  const balances = await prisma.user.findUnique({ where: { id: authorId }, select: { cash: true, tokens: true } });
  return { choreography, cashRemaining: balances.cash, tokensRemaining: balances.tokens, replayed: true };
}

function stripPlayers(team) {
  if (!team) return null;
  const { players, ...rest } = team;
  return rest;
}

/**
 * Resolves a team's saved Prim 11 + tactics into a display-ready shape for
 * the stadium "Primul 11" tab: formation, the three tactic knobs, and 11
 * slots each carrying either the assigned player summary or null. Returns
 * null when the team has no lineup saved yet.
 */
async function resolveLineup(teamId) {
  if (!teamId) return null;
  const lineup = await prisma.lineup.findUnique({ where: { teamId } });
  if (!lineup) return null;

  const slots = JSON.parse(lineup.slotsJson);
  const playerIds = slots.map(s => s.playerId).filter(Boolean);
  const players = playerIds.length
    ? await prisma.user.findMany({
        where: { id: { in: playerIds } },
        select: { id: true, firstName: true, lastName: true, position: true, level: true, nationality: true },
      })
    : [];
  const byId = new Map(players.map(p => [p.id, p]));

  return {
    formation: lineup.formation,
    style: lineup.style,
    marking: lineup.marking,
    pressing: lineup.pressing,
    captainId: lineup.captainId,
    penaltyTakerId: lineup.penaltyTakerId,
    cornerTakerId: lineup.cornerTakerId,
    slots: slots.map(s => ({
      position: s.position,
      player: s.playerId ? byId.get(s.playerId) || null : null,
    })),
  };
}

const SQUAD_SELECT = { id: true, level: true, status: true, firstName: true, lastName: true, position: true };
const EVENT_PLAYER_SELECT = { id: true, firstName: true, lastName: true, position: true };

/**
 * Parses a match's stored shootout (see matchSim.simulateShootout) and
 * attaches each taker's name. Returns null when there was no shootout, or
 * for one played before the kick order was stored.
 */
async function resolvePenaltyKicks(json) {
  if (!json) return null;
  let kicks;
  try { kicks = JSON.parse(json); } catch { return null; }
  if (!Array.isArray(kicks) || !kicks.length) return null;

  const ids = [...new Set(kicks.map(k => k.playerId).filter(Boolean))];
  const players = ids.length
    ? await prisma.user.findMany({ where: { id: { in: ids } }, select: EVENT_PLAYER_SELECT })
    : [];
  const byId = new Map(players.map(p => [p.id, p]));
  return kicks.map(k => ({
    side: k.side === "AWAY" ? "AWAY" : "HOME",
    scored: !!k.scored,
    player: k.playerId ? byId.get(k.playerId) || null : null,
  }));
}

// GET /api/matches/:id
async function getMatch(req, res, next) {
  try {
    const match = await prisma.match.findUnique({
      where: { id: req.params.id },
      include: {
        homeTeam: { include: { players: { select: SQUAD_SELECT } } },
        awayTeam: { include: { players: { select: SQUAD_SELECT } } },
        league: true,
        // Explicit select — this endpoint is public, so the involved players
        // must never come back as full User rows (email, password hash, …).
        events: { include: { scorer: { select: EVENT_PLAYER_SELECT }, assistBy: { select: EVENT_PLAYER_SELECT } }, orderBy: { minute: "asc" } },
        choreographies: {
          include: { author: { select: { id: true, firstName: true, lastName: true, level: true, nationality: true } } },
          orderBy: { createdAt: "desc" },
        },
      },
    });
    if (!match) return res.status(404).json({ error: "Meciul nu există." });

    // Pre-match, show the live sum of active-squad levels (squads can still
    // change); once played, the snapshot taken at simulation time is authoritative.
    const liveHomeTotal = match.homeTeam ? totalLevel(match.homeTeam.players.filter(p => p.status === "ACTIVE")) : 0;
    const liveAwayTotal = match.awayTeam ? totalLevel(match.awayTeam.players.filter(p => p.status === "ACTIVE")) : 0;

    const [homeLineup, awayLineup, penaltyKicks, ratingRows] = await Promise.all([
      resolveLineup(match.homeTeamId),
      resolveLineup(match.awayTeamId),
      resolvePenaltyKicks(match.penaltyKicksJson),
      match.status === "PLAYED"
        ? prisma.matchPlayerRating.findMany({ where: { matchId: match.id }, select: { userId: true, rating: true } })
        : [],
    ]);

    const { penaltyKicksJson, ...matchRest } = match;
    const squadOf = (team) => (team ? team.players.filter(p => p.status === "ACTIVE").map(({ status, ...p }) => p) : []);

    res.json({
      match: {
        ...matchRest,
        penaltyKicks,
        isDerby: !!match.homeTeam && !!match.awayTeam
          && (match.homeTeam.rivalTeamId === match.awayTeamId || match.awayTeam.rivalTeamId === match.homeTeamId),
        // Active rosters — what the simulation fields when a team has no
        // complete Prim 11 (see matchService.buildMatchSquad); the Match Day
        // replay uses them for the pitch and the player ratings.
        homeSquad: squadOf(match.homeTeam),
        awaySquad: squadOf(match.awayTeam),
        homeTeam: stripPlayers(match.homeTeam),
        awayTeam: stripPlayers(match.awayTeam),
        homeTotalLevel: match.status === "PLAYED" ? match.homeTotalLevel : liveHomeTotal,
        awayTotalLevel: match.status === "PLAYED" ? match.awayTotalLevel : liveAwayTotal,
        homeLineup,
        awayLineup,
        // Stored ratings (6.0–10.0); empty for matches played before ratings existed.
        playerRatings: ratingRows.map(r => ({ userId: r.userId, rating: r.rating / 10 })),
      },
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/matches/:id/simulate   (admin only)
// Manual trigger — normally matches simulate automatically once their
// kickoff time passes (via the match-scheduler cron in the flashcup-workers
// repo), this endpoint lets an admin force it early for testing/demo purposes.
async function simulateNow(req, res, next) {
  try {
    const match = await simulateAndPersistMatch(req.params.id);
    res.json({ match });
  } catch (err) {
    next(err);
  }
}

// POST /api/matches/:id/choreography   { rows, cells }
// cells is a `rows`-length array of 10-cell rows; each cell is either null
// or { type: "color"|"letter"|"number"|"sticker", value: string }. Costs
// cash (color=10, letter/number=30, sticker=100 per cell) plus a flat 1
// token per choreography regardless of size, and grants the author's team
// "influence" = cost * (author level * 0.3), factored into the simulation.
// A player may submit any number of choreographies for the same match
// (each is its own purchase), as long as it's still before kickoff.
async function addChoreography(req, res, next) {
  try {
    const user = req.user;
    if (!user.teamId) return res.status(409).json({ error: "Nu faci parte din nicio echipă." });

    // Idempotency: a retried submit (slow network, double tap) with the same
    // key gets the original choreography back instead of paying twice.
    const rawKey = req.body?.clientRequestId;
    const clientRequestId = typeof rawKey === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(rawKey) ? rawKey : null;
    if (clientRequestId) {
      const existing = await findReplay(user.id, clientRequestId);
      if (existing) return res.status(200).json(existing);
    }

    const match = await prisma.match.findUnique({ where: { id: req.params.id } });
    if (!match) return res.status(404).json({ error: "Meciul nu există." });
    if (match.status !== "SCHEDULED") {
      return res.status(409).json({ error: "Poți adăuga influență doar înainte de începerea meciului." });
    }
    if (match.homeTeamId !== user.teamId && match.awayTeamId !== user.teamId) {
      return res.status(403).json({ error: "Poți influența doar meciurile propriei echipe." });
    }

    const { rows, cells } = req.body;
    if (!Number.isInteger(rows) || rows < 1 || rows > MAX_ROWS) {
      return res.status(400).json({ error: `Numărul de rânduri trebuie să fie între 1 și ${MAX_ROWS}.` });
    }
    if (!Array.isArray(cells) || cells.length !== rows) {
      return res.status(400).json({ error: "Grila trimisă nu corespunde numărului de rânduri." });
    }

    let cost = 0;
    for (const row of cells) {
      if (!Array.isArray(row) || row.length !== FIXED_COLS) {
        return res.status(400).json({ error: `Fiecare rând trebuie să aibă exact ${FIXED_COLS} pătrate.` });
      }
      for (const cell of row) {
        if (cell === null || cell === undefined) continue;
        if (!cell.type || !CELL_COST[cell.type]) {
          return res.status(400).json({ error: "Tip de pătrățel invalid — acceptate: color, letter, number, sticker." });
        }
        if (cell.type === "sticker" && !STICKER_KEYS.has(cell.value)) {
          return res.status(400).json({ error: "Sticker necunoscut." });
        }
        cost += CELL_COST[cell.type];
      }
    }

    if (cost === 0) return res.status(400).json({ error: "Coregrafia este goală — adaugă cel puțin un pătrățel." });
    if (user.cash < cost) return res.status(409).json({ error: `Nu ai suficienți bani. Cost: ${cost}, disponibil: ${user.cash}.` });
    if (user.tokens < CHOREOGRAPHY_TOKEN_COST) {
      return res.status(409).json({ error: `Ai nevoie de ${CHOREOGRAPHY_TOKEN_COST} token pentru o coregrafie. Disponibil: ${user.tokens}.` });
    }

    // Starters in the team's saved Prim 11 contribute 15% more crowd
    // influence than bench players.
    let starterBonus = 1;
    const lineup = await prisma.lineup.findUnique({ where: { teamId: user.teamId } });
    if (lineup) {
      try {
        const slots = JSON.parse(lineup.slotsJson);
        if (slots.some(s => s.playerId === user.id)) starterBonus = 1.15;
      } catch { /* malformed lineup — treat as bench */ }
    }

    // A live DOUBLE_CHOREO_INFLUENCE event doubles the influence for the same cost.
    let influenceMult = await multiplierFor("DOUBLE_CHOREO_INFLUENCE");
    // DERBY_WEEK: choreographies for a derby (rival) match count double too.
    const derbyWeek = await getActiveEvent("DERBY_WEEK");
    if (derbyWeek) {
      const teams = await prisma.team.findMany({ where: { id: { in: [match.homeTeamId, match.awayTeamId] } }, select: { id: true, rivalTeamId: true } });
      const isDerby = teams.some(t => t.rivalTeamId && [match.homeTeamId, match.awayTeamId].includes(t.rivalTeamId));
      if (isDerby) influenceMult *= derbyWeek.config?.multiplier ?? 2;
    }
    const traitMult = traitList(user.traitsJson).includes("ICON") ? ICON_INFLUENCE_MULT : 1;
    const influence = cost * (user.level * 0.3) * starterBonus * influenceMult * traitMult;
    const isHome = match.homeTeamId === user.teamId;

    let choreography;
    let balances;
    try {
      ({ choreography, balances } = await prisma.$transaction(async (tx) => {
        // Conditional decrement: only succeeds while the balance still covers
        // the cost, so concurrent submits can never overdraw cash/tokens.
        const spent = await tx.user.updateMany({
          where: { id: user.id, cash: { gte: cost }, tokens: { gte: CHOREOGRAPHY_TOKEN_COST } },
          data: { cash: { decrement: cost }, tokens: { decrement: CHOREOGRAPHY_TOKEN_COST } },
        });
        if (spent.count === 0) throw httpError(409, "Nu ai suficienți bani sau tokeni pentru această coregrafie.");

        // Re-check the match is still open inside the transaction (it may have
        // been simulated since we read it).
        const open = await tx.match.updateMany({
          where: { id: match.id, status: "SCHEDULED" },
          data: isHome ? { homeInfluence: { increment: influence } } : { awayInfluence: { increment: influence } },
        });
        if (open.count === 0) throw httpError(409, "Poți adăuga influență doar înainte de începerea meciului.");

        const choreography = await tx.choreography.create({
          data: {
            matchId: match.id,
            teamId: user.teamId,
            authorId: user.id,
            rows,
            cols: FIXED_COLS,
            cellsJson: JSON.stringify(cells),
            cost,
            influence,
            clientRequestId,
          },
          include: { author: { select: CHOREO_AUTHOR_SELECT } },
        });
        const balances = await tx.user.findUnique({ where: { id: user.id }, select: { cash: true, tokens: true } });
        return { choreography, balances };
      }));
    } catch (err) {
      // A concurrent retry with the same key won the race — return its result.
      if (err.code === "P2002" && clientRequestId) {
        const existing = await findReplay(user.id, clientRequestId);
        if (existing) return res.status(200).json(existing);
      }
      if (err.status) return res.status(err.status).json({ error: err.message });
      throw err;
    }

    trackFeature("CHOREO");
    trackEconomy("CHOREO", { cash: -cost, tokens: -CHOREOGRAPHY_TOKEN_COST });
    await bumpMissions(user.id, "CHOREO");

    res.status(201).json({ choreography, cashRemaining: balances.cash, tokensRemaining: balances.tokens });
  } catch (err) {
    next(err);
  }
}

module.exports = { getMatch, simulateNow, addChoreography };
