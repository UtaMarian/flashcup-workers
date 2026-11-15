const prisma = require("../config/db");
const { simulateMatch, simulateShootout } = require("../utils/matchSim");
const { levelFromTotalXp } = require("../utils/xp");
const { resolveMatchSquad } = require("./squadService");
const { bumpMissions } = require("./missionsService");
const { settlePredictionsForMatch } = require("./predictionService");
const { awardCupTrophyAtFinal, CUP_TYPES } = require("./seasonService");
const { createMatchRewards, enqueueLevelUps } = require("./rewardService");
const { multiplierFor, getActiveEvent } = require("./eventsService");

const GOAL_XP = 120;
const ASSIST_XP = 70;
const APPEARANCE_XP = 25;
const DERBY_MULT = 1.5; // a match against the club's rival pays this much more XP and rewards

/** One team's fielded side for a match — see squadService.resolveMatchSquad. */
async function buildMatchSquad(teamId, activePlayers) {
  const lineup = await prisma.lineup.findUnique({ where: { teamId } });
  return resolveMatchSquad(lineup, activePlayers);
}

/**
 * Simulates a single scheduled match, persists the result + goal/assist
 * events, updates career stats (goals/assists/matches) for every involved
 * player, and grants XP (recalculating level via the exponential curve).
 */
async function simulateAndPersistMatch(matchId) {
  const match = await prisma.match.findUnique({
    where: { id: matchId },
    include: {
      homeTeam: { include: { players: true } },
      awayTeam: { include: { players: true } },
      league: true,
      choreographies: { select: { authorId: true, influence: true, createdAt: true } },
    },
  });

  if (!match) throw Object.assign(new Error("Meciul nu există."), { status: 404 });
  if (match.status === "PLAYED") throw Object.assign(new Error("Meciul a fost deja simulat."), { status: 409 });
  if (!match.homeTeamId || !match.awayTeamId) {
    throw Object.assign(new Error("Echipele nu sunt încă stabilite — se așteaptă rezultatul rundei anterioare."), { status: 409 });
  }

  const activeHome = match.homeTeam.players.filter(p => p.status === "ACTIVE");
  const activeAway = match.awayTeam.players.filter(p => p.status === "ACTIVE");

  const homeMatchSquad = await buildMatchSquad(match.homeTeamId, activeHome);
  const awayMatchSquad = await buildMatchSquad(match.awayTeamId, activeAway);

  const result = simulateMatch(homeMatchSquad.squad, awayMatchSquad.squad, match.homeTeamId, match.awayTeamId, {
    homeInfluence: match.homeInfluence,
    awayInfluence: match.awayInfluence,
    homeTactics: homeMatchSquad.tactics,
    awayTactics: awayMatchSquad.tactics,
    homeRoles: homeMatchSquad.roles,
    awayRoles: awayMatchSquad.roles,
  });

  // Knockout matches can't end in a draw — resolve ties on penalties,
  // biased slightly toward the stronger squad, same as regulation time.
  // (Round-robin LIGA matches can legitimately end in a draw: winnerTeamId
  // stays null there.)
  let winnerTeamId = null;
  let penaltyScore = null;
  let penaltyKicksJson = null;
  if (result.homeGoals > result.awayGoals) winnerTeamId = match.homeTeamId;
  else if (result.awayGoals > result.homeGoals) winnerTeamId = match.awayTeamId;
  else if (match.bracketRound) {
    const totalAvg = (result.homeAvg + result.awayAvg) || 1;
    const shootout = simulateShootout(homeMatchSquad.squad, awayMatchSquad.squad, result.homeAvg / totalAvg, {
      HOME: homeMatchSquad.roles?.penaltyTakerId, AWAY: awayMatchSquad.roles?.penaltyTakerId,
    });
    winnerTeamId = shootout.homeWins ? match.homeTeamId : match.awayTeamId;
    penaltyScore = `${shootout.homeScore}-${shootout.awayScore}`;
    penaltyKicksJson = JSON.stringify(shootout.kicks);
  }

  // Live events that affect this match's payouts / XP (resolved once).
  const [eventXpMult, eventRewardMult, goalAssistEvent] = await Promise.all([
    multiplierFor("DOUBLE_MATCH_XP"),
    multiplierFor("DOUBLE_MATCH_REWARDS"),
    getActiveEvent("DOUBLE_GOAL_ASSIST_REWARDS"),
  ]);
  const isDerby = match.homeTeam.rivalTeamId === match.awayTeamId || match.awayTeam.rivalTeamId === match.homeTeamId;
  const matchXpMult = eventXpMult * (isDerby ? DERBY_MULT : 1);
  const rewardMult = eventRewardMult * (isDerby ? DERBY_MULT : 1);
  // Only GOAL events carry a scoring/assisting player — SHOT/CHANCE/CORNER/CARD
  // events also stamp `scorerId` (whoever's "involved"), so this must stay
  // scoped to goals or every shot-taker would wrongly count as a scorer.
  const goalEvents = result.events.filter(e => e.type === "GOAL");
  const scorerIds = new Set(goalEvents.map(e => e.scorerId).filter(Boolean));
  const assistIds = new Set(goalEvents.map(e => e.assistId).filter(Boolean));

  await prisma.$transaction(async (tx) => {
    await tx.match.update({
      where: { id: match.id },
      data: {
        status: "PLAYED",
        homeGoals: result.homeGoals,
        awayGoals: result.awayGoals,
        homeAvgLevel: result.homeAvg,
        awayAvgLevel: result.awayAvg,
        homeTotalLevel: result.homeTotal,
        awayTotalLevel: result.awayTotal,
        simulatedAt: new Date(),
        penaltyScore,
        penaltyKicksJson,
        // What each side actually lined up with — the scouting report a
        // future opponent's manager gets (manager.controller getScouting).
        homeTacticsJson: homeMatchSquad.tactics ? JSON.stringify(homeMatchSquad.tactics) : null,
        awayTacticsJson: awayMatchSquad.tactics ? JSON.stringify(awayMatchSquad.tactics) : null,
        winnerTeamId,
        events: { create: result.events.map(e => ({
          minute: e.minute, type: e.type, detail: e.detail || null, teamId: e.teamId,
          scorerId: e.scorerId, assistId: e.assistId,
        })) },
      },
    });

    if (match.nextMatchId && winnerTeamId) {
      await tx.match.update({
        where: { id: match.nextMatchId },
        data: match.nextMatchSlot === "AWAY" ? { awayTeamId: winnerTeamId } : { homeTeamId: winnerTeamId },
      });
    }

    // Appearance XP + totalMatches for every player who was in the squad.
    const allPlayers = [...activeHome, ...activeAway];
    for (const p of allPlayers) {
      const goals = goalEvents.filter(e => e.scorerId === p.id).length;
      const assists = goalEvents.filter(e => e.assistId === p.id).length;
      const xpGain = (APPEARANCE_XP + goals * GOAL_XP + assists * ASSIST_XP) * matchXpMult;
      const derived = levelFromTotalXp(p.xp + xpGain);

      await tx.user.update({
        where: { id: p.id },
        data: {
          totalMatches: { increment: 1 },
          totalGoals: { increment: goals },
          totalAssists: { increment: assists },
          xp: derived.totalXp,
          level: derived.level,
          energy: Math.max(0, p.energy - 15),
        },
      });
      await enqueueLevelUps(tx, p.id, p.level, derived.level);
    }

    // Pending post-match payouts for every influence contributor (+ MVP),
    // scaled / extended by any live reward events.
    await createMatchRewards(tx, match, match.choreographies, {
      rewardMult,
      goalAssistEvent,
      scorerIds,
      assistIds,
    });
  });

  // Weekly "play matches" mission — real players only.
  for (const p of [...activeHome, ...activeAway]) {
    if (!p.isBot) await bumpMissions(p.id, "MATCH");
  }

  await settlePredictionsForMatch({
    id: match.id,
    leagueId: match.leagueId,
    leagueType: match.league?.type,
    scheduledAt: match.scheduledAt,
    homeGoals: result.homeGoals,
    awayGoals: result.awayGoals,
  });

  // Every knockout cup — Cupa Internă, Cupa Campionilor, Cupa Internațională
  // — is decided the moment its final is played: trophy, prize money, feed
  // post and trophy-case entries are awarded here, not at season close.
  // (The championship / LIGA is still decided at season close.)
  if (match.bracketRound === "F" && winnerTeamId) {
    const league = await prisma.league.findUnique({ where: { id: match.leagueId } });
    if (league && CUP_TYPES.includes(league.type)) {
      await awardCupTrophyAtFinal(league);
    }
  }

  return prisma.match.findUnique({
    where: { id: match.id },
    include: { homeTeam: true, awayTeam: true, events: true },
  });
}

/** Simulates every match that is SCHEDULED and whose kickoff time has passed. */
async function simulateDueMatches() {
  const due = await prisma.match.findMany({
    where: {
      status: "SCHEDULED",
      scheduledAt: { lte: new Date() },
      homeTeamId: { not: null },
      awayTeamId: { not: null },
    },
    select: { id: true },
  });

  const results = [];
  for (const m of due) {
    try {
      results.push(await simulateAndPersistMatch(m.id));
    } catch (err) {
      console.error(`Eroare la simularea meciului ${m.id}:`, err.message);
    }
  }
  return results;
}

module.exports = { simulateAndPersistMatch, simulateDueMatches };
