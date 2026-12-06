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

// National competitions: they belong to a country (countryCode — the league
// pyramid: one cup for every division of the country). Older ones without a
// countryCode are tied to their championship through parentLeagueId.
const NATIONAL_CUP_TYPES = new Set(["CUPA_INTERNA", "SUPERCUPA_NATIONALA"]);

/** { teamLeagueId, teamCountryCode } — the championship (and its country) of the user's team. */
async function bettingContext(user) {
  if (!user.teamId) return { teamLeagueId: null, teamCountryCode: null };
  const team = await prisma.team.findUnique({ where: { id: user.teamId }, select: { leagueId: true, league: { select: { countryCode: true } } } });
  return { teamLeagueId: team?.leagueId || null, teamCountryCode: team?.league?.countryCode || null };
}

/** `league` needs id, type, parentLeagueId and countryCode. */
function isLeagueVisible(league, { teamLeagueId, teamCountryCode }) {
  if (ALWAYS_VISIBLE_TYPES.has(league.type)) return true;
  if (!teamLeagueId) return false;
  if (league.type === "LIGA") return league.id === teamLeagueId;
  if (NATIONAL_CUP_TYPES.has(league.type)) {
    if (league.countryCode && teamCountryCode) return league.countryCode === teamCountryCode;
    return league.parentLeagueId === teamLeagueId;
  }
  return false;
}

/** May this user place a new bet on a match of `leagueId`? */
async function canBetOnLeague(user, leagueId) {
  const [league, ctx] = await Promise.all([
    prisma.league.findUnique({ where: { id: leagueId }, select: { id: true, type: true, parentLeagueId: true, countryCode: true } }),
    bettingContext(user),
  ]);
  return !!league && isLeagueVisible(league, ctx);
}

module.exports = { ALWAYS_VISIBLE_TYPES, bettingContext, isLeagueVisible, canBetOnLeague };
