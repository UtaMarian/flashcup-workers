const prisma = require("../config/db");
const { expectedGoals, outcomeProbabilities } = require("../utils/matchSim");
const { traitList } = require("../utils/traits");

const OUT_OF_POSITION_PENALTY = 0.9; // 10% level penalty for a starter fielded outside their slot's position

// The User columns the simulator reads — everything a caller must select
// for a player it wants to pass through toSimPlayer().
const SIM_PLAYER_SELECT = {
  id: true, level: true, position: true, status: true, energy: true,
  attrSpeed: true, attrTechnique: true, attrPassing: true,
  attrPhysical: true, attrDefense: true, attrAttack: true,
  traitsJson: true,
};

/** A User row → the player shape utils/matchSim.js works with. */
function toSimPlayer(user, position = user.position, levelFactor = 1) {
  return {
    id: user.id,
    level: Math.round(user.level * levelFactor),
    position,
    energy: user.energy,
    traits: traitList(user.traitsJson),
    attrs: {
      speed: user.attrSpeed, technique: user.attrTechnique, passing: user.attrPassing,
      physical: user.attrPhysical, defense: user.attrDefense, attack: user.attrAttack,
    },
  };
}

/**
 * Resolves what one team actually fields: the 11 starters from its saved
 * Lineup (if every slot still resolves to an ACTIVE player on the team) with
 * that lineup's tactics, and a small level penalty for a starter played out
 * of position. Falls back to the full active roster with no tactics
 * (neutral) otherwise — the safety net that keeps teams without a complete
 * lineup playing.
 *
 * Returns { squad, tactics, roles } — tactics is { formation, style,
 * marking, pressing } or null; roles is { captainId, penaltyTakerId,
 * cornerTakerId } (each a starter's id or null) or null.
 */
function resolveMatchSquad(lineup, activePlayers) {
  const fallback = { squad: activePlayers.map(p => toSimPlayer(p)), tactics: null, roles: null };
  if (!lineup) return fallback;

  let slots;
  try { slots = JSON.parse(lineup.slotsJson); } catch { return fallback; }
  const byId = new Map(activePlayers.map(p => [p.id, p]));
  const starters = slots.map(s => (s.playerId ? byId.get(s.playerId) : null));
  if (!starters.length || starters.some(p => !p)) return fallback;

  return {
    squad: starters.map((player, i) => toSimPlayer(
      player,
      slots[i].position,
      slots[i].position === player.position ? 1 : OUT_OF_POSITION_PENALTY
    )),
    tactics: { formation: lineup.formation, style: lineup.style, marking: lineup.marking, pressing: lineup.pressing },
    roles: {
      captainId: byId.has(lineup.captainId) ? lineup.captainId : null,
      penaltyTakerId: byId.has(lineup.penaltyTakerId) ? lineup.penaltyTakerId : null,
      cornerTakerId: byId.has(lineup.cornerTakerId) ? lineup.cornerTakerId : null,
    },
  };
}

/* ---------------------------------------------------------
   PREDICTION ODDS
   Decimal odds for 1 / X / 2, derived from the same expected-
   goals model the simulator uses, on the squads / lineups /
   crowd influence as they stand right now. They move until
   kickoff; a prediction locks in the price it was placed at.
--------------------------------------------------------- */

const ODDS_MARGIN = 0.92; // the house keeps 8%
const MIN_ODDS = 1.1;
const MAX_ODDS = 8;

const priceFor = (probability) =>
  Math.round(Math.max(MIN_ODDS, Math.min(MAX_ODDS, ODDS_MARGIN / Math.max(probability, 0.001))) * 100) / 100;

/**
 * Odds for a batch of matches — `{ [matchId]: { "1": 1.45, "X": 4.2, "2": 6.1 } }`.
 * Each match needs id, homeTeamId, awayTeamId, homeInfluence, awayInfluence;
 * matches without both teams known are skipped. Two queries total, however
 * many matches are passed.
 */
async function oddsForMatches(matches) {
  const ready = matches.filter(m => m.homeTeamId && m.awayTeamId);
  if (!ready.length) return {};
  const teamIds = [...new Set(ready.flatMap(m => [m.homeTeamId, m.awayTeamId]))];

  const [players, lineups] = await Promise.all([
    prisma.user.findMany({
      where: { teamId: { in: teamIds }, status: "ACTIVE" },
      select: { ...SIM_PLAYER_SELECT, teamId: true },
    }),
    prisma.lineup.findMany({ where: { teamId: { in: teamIds } } }),
  ]);
  const playersByTeam = {};
  for (const p of players) (playersByTeam[p.teamId] ||= []).push(p);
  const lineupByTeam = Object.fromEntries(lineups.map(l => [l.teamId, l]));
  const sides = Object.fromEntries(
    teamIds.map(id => [id, resolveMatchSquad(lineupByTeam[id], playersByTeam[id] || [])])
  );

  const odds = {};
  for (const m of ready) {
    const home = sides[m.homeTeamId];
    const away = sides[m.awayTeamId];
    const { homeExpected, awayExpected } = expectedGoals(home.squad, away.squad, {
      homeInfluence: m.homeInfluence, awayInfluence: m.awayInfluence,
      homeTactics: home.tactics, awayTactics: away.tactics,
      homeRoles: home.roles, awayRoles: away.roles,
    });
    const p = outcomeProbabilities(homeExpected, awayExpected);
    odds[m.id] = { 1: priceFor(p.home), X: priceFor(p.draw), 2: priceFor(p.away) };
  }
  return odds;
}

module.exports = { SIM_PLAYER_SELECT, toSimPlayer, resolveMatchSquad, oddsForMatches, OUT_OF_POSITION_PENALTY };
