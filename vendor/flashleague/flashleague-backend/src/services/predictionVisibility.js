const prisma = require("../config/db");

// Which competitions a user may see and bet on in Predicții:
//   - their own team's championship (LIGA), its national cup (CUPA_INTERNA)
//     and its national supercup (SUPERCUPA_NATIONALA);
//   - every Cupa Campionilor, Cupa Internațională and Supercupa Internațională.
// Competitions outside this set are hidden from the board and refused for new
// bets. Bets a user already holds there stay visible (see getBoard), so they
// can still be followed, collected or cancelled.
const ALWAYS_VISIBLE_TYPES = new Set([
  "CUPA_CAMPIONILOR",
  "CUPA_INTERNATIONALA",
  "SUPERCUPA_INTERNATIONALA",
]);

// National competitions tied to a championship through parentLeagueId.
const NATIONAL_CUP_TYPES = new Set(["CUPA_INTERNA", "SUPERCUPA_NATIONALA"]);

/** { teamLeagueId } — the championship of the user's team, null without a team. */
async function bettingContext(user) {
  if (!user.teamId) return { teamLeagueId: null };
  const team = await prisma.team.findUnique({ where: { id: user.teamId }, select: { leagueId: true } });
  return { teamLeagueId: team?.leagueId || null };
}

/** `league` needs id, type and parentLeagueId. */
function isLeagueVisible(league, { teamLeagueId }) {
  if (ALWAYS_VISIBLE_TYPES.has(league.type)) return true;
  if (!teamLeagueId) return false;
  if (league.type === "LIGA") return league.id === teamLeagueId;
  if (NATIONAL_CUP_TYPES.has(league.type)) return league.parentLeagueId === teamLeagueId;
  return false;
}

/** May this user place a new bet on a match of `leagueId`? */
async function canBetOnLeague(user, leagueId) {
  const [league, ctx] = await Promise.all([
    prisma.league.findUnique({ where: { id: leagueId }, select: { id: true, type: true, parentLeagueId: true } }),
    bettingContext(user),
  ]);
  return !!league && isLeagueVisible(league, ctx);
}

module.exports = { ALWAYS_VISIBLE_TYPES, bettingContext, isLeagueVisible, canBetOnLeague };
