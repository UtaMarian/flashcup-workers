const prisma = require("../config/db");
const { simulateMatch, simulateShootout } = require("../utils/matchSim");
const { levelFromTotalXp } = require("../utils/xp");
const { resolveMatchSquad } = require("./squadService");
const { bumpMissions } = require("./missionsService");
const { settlePredictionsForMatch } = require("./predictionService");
const { awardCupTrophyAtFinal, CUP_TYPES } = require("./seasonService");
const { createMatchRewards, enqueueLevelUps } = require("./rewardService");
const { multiplierFor, getActiveEvent } = require("./eventsService");
const { applyMatchResult: applyAuthorityResult } = require("./authorityService");
const { computeMatchRatings } = require("./playerCardService");
const seasonPass = require("./seasonPassService");

const GOAL_XP = 120;
const ASSIST_XP = 70;
const APPEARANCE_XP = 25;
const DERBY_MULT = 1.5; // a match against the club's rival pays this much more XP and rewards

const MATCH_INCLUDE = {
  homeTeam: { include: { players: true } },
  awayTeam: { include: { players: true } },
  league: true,
  choreographies: { select: { authorId: true, influence: true, createdAt: true } },
};

/** One team's fielded side for a match — see squadService.resolveMatchSquad. */
async function buildMatchSquad(teamId, activePlayers) {
  const lineup = await prisma.lineup.findUnique({ where: { teamId } });
  return resolveMatchSquad(lineup, activePlayers);
}

function isDerbyMatch(match) {
  return match.homeTeam.rivalTeamId === match.awayTeamId || match.awayTeam.rivalTeamId === match.homeTeamId;
}

/**
 * Kickoff: fields both squads and runs the base simulation. Used by the
 * instant path and by the live broadcast (which keeps this result hidden
 * and reveals it minute by minute — see liveMatchService).
 */
async function runKickoff(match) {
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

  return {
    result,
    homeSquad: homeMatchSquad.squad,
    awaySquad: awayMatchSquad.squad,
    homeTactics: homeMatchSquad.tactics,
    awayTactics: awayMatchSquad.tactics,
    homeRoles: homeMatchSquad.roles,
    awayRoles: awayMatchSquad.roles,
    // Only what the payout step needs (ids + bot flag), so a live snapshot stays small.
    participants: [
      ...activeHome.map(p => ({ id: p.id, isBot: p.isBot, teamId: match.homeTeamId })),
      ...activeAway.map(p => ({ id: p.id, isBot: p.isBot, teamId: match.awayTeamId })),
    ],
  };
}

/**
 * Final whistle: decides the winner (penalties for a drawn knockout tie),
 * persists the result + events, and pays out XP, career stats, rewards,
 * missions, predictions and cup trophies. `fromStatus` is the status the
 * match must still be in — the flip to PLAYED is conditional on it, so two
 * concurrent finalizers (worker + admin "simulate now") can't pay out twice.
 */
async function persistFinalResult(match, kick, fromStatus) {
  const { result, homeSquad, awaySquad, homeTactics, awayTactics, homeRoles, awayRoles, participants } = kick;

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
    const shootout = simulateShootout(homeSquad, awaySquad, result.homeAvg / totalAvg, {
      HOME: homeRoles?.penaltyTakerId, AWAY: awayRoles?.penaltyTakerId,
    });
    winnerTeamId = shootout.homeWins ? match.homeTeamId : match.awayTeamId;
    penaltyScore = `${shootout.homeScore}-${shootout.awayScore}`;
    penaltyKicksJson = JSON.stringify(shootout.kicks);
  }

  // Live events that affect this match's payouts / XP (resolved once).
  const isDerby = isDerbyMatch(match);
  const [eventXpMult, eventRewardMult, goalAssistEvent, derbyWeek] = await Promise.all([
    multiplierFor("DOUBLE_MATCH_XP"),
    multiplierFor("DOUBLE_MATCH_REWARDS"),
    getActiveEvent("DOUBLE_GOAL_ASSIST_REWARDS"),
    isDerby ? getActiveEvent("DERBY_WEEK") : null,
  ]);
  // A live DERBY_WEEK event multiplies the derby bonus again (config.multiplier, default 2).
  const derbyMult = isDerby ? DERBY_MULT * (derbyWeek ? (derbyWeek.config?.multiplier ?? 2) : 1) : 1;
  const matchXpMult = eventXpMult * derbyMult;
  const rewardMult = eventRewardMult * derbyMult;
  // Only GOAL events carry a scoring/assisting player — SHOT/CHANCE/CORNER/CARD
  // events also stamp `scorerId` (whoever's "involved"), so this must stay
  // scoped to goals or every shot-taker would wrongly count as a scorer.
  const goalEvents = result.events.filter(e => e.type === "GOAL");
  const scorerIds = new Set(goalEvents.map(e => e.scorerId).filter(Boolean));
  const assistIds = new Set(goalEvents.map(e => e.assistId).filter(Boolean));

  // Player levels crossed in this match — Season Pass points after commit.
  const levelUps = [];

  const finalized = await prisma.$transaction(async (tx) => {
    const flipped = await tx.match.updateMany({
      where: { id: match.id, status: fromStatus },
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
        homeTacticsJson: homeTactics ? JSON.stringify(homeTactics) : null,
        awayTacticsJson: awayTactics ? JSON.stringify(awayTactics) : null,
        winnerTeamId,
        liveStateJson: null,
      },
    });
    if (flipped.count === 0) return false; // someone else finalized it first

    await tx.matchEvent.createMany({
      data: result.events.map(e => ({
        matchId: match.id, minute: e.minute, type: e.type, detail: e.detail || null, teamId: e.teamId,
        scorerId: e.scorerId, assistId: e.assistId,
      })),
    });

    // Per-player 6.0–10.0 ratings for everyone on the pitch (player card form).
    const ratings = computeMatchRatings(match, result, homeSquad, awaySquad);
    if (ratings.length) await tx.matchPlayerRating.createMany({ data: ratings, skipDuplicates: true });

    if (match.nextMatchId && winnerTeamId) {
      await tx.match.update({
        where: { id: match.nextMatchId },
        data: match.nextMatchSlot === "AWAY" ? { awayTeamId: winnerTeamId } : { homeTeamId: winnerTeamId },
      });
    }

    // Appearance XP + totalMatches for every player who was in the squad.
    for (const p of participants) {
      const goals = goalEvents.filter(e => e.scorerId === p.id).length;
      const assists = goalEvents.filter(e => e.assistId === p.id).length;
      // Bots stay level 1 forever — they still count goals/assists/matches, but never gain XP.
      const xpGain = p.isBot ? 0 : Math.round((APPEARANCE_XP + goals * GOAL_XP + assists * ASSIST_XP) * matchXpMult);

      // Relative update against the row's *current* values — the squad was
      // read at kickoff, and the player may have trained / been regenerated
      // since; absolute writes would silently undo that.
      const [row] = await tx.$queryRaw`
        UPDATE "User" SET
          "totalMatches" = "totalMatches" + 1,
          "totalGoals"   = "totalGoals" + ${goals},
          "totalAssists" = "totalAssists" + ${assists},
          "xp"           = "xp" + ${xpGain},
          "energy"       = GREATEST("energy" - 15, 0),
          "updatedAt"    = NOW()
        WHERE "id" = ${p.id}
        RETURNING "xp", "level"`;
      if (!row) continue;
      const derived = levelFromTotalXp(row.xp);
      if (derived.level !== row.level) {
        await tx.user.update({ where: { id: p.id }, data: { level: derived.level } });
        await enqueueLevelUps(tx, p.id, row.level, derived.level);
        if (derived.level > row.level) levelUps.push({ userId: p.id, from: row.level, to: derived.level });
      }
    }

    // Pending post-match payouts for every influence contributor (+ MVP),
    // scaled / extended by any live reward events.
    await createMatchRewards(tx, match, match.choreographies, {
      rewardMult,
      goalAssistEvent,
      scorerIds,
      assistIds,
    });
    return true;
  }, { maxWait: 10000, timeout: 60000 });

  if (!finalized) return null;

  // Manager authority — runs once, after the PLAYED flip won the race.
  await applyAuthorityResult(match, winnerTeamId, isDerby);

  // Weekly "play matches" mission — real players only.
  for (const p of participants) {
    if (!p.isBot) await bumpMissions(p.id, "MATCH");
  }

  // Season Pass: appearance, win, goals, assists, MVP and level-ups.
  // Live snapshots taken before participants carried teamId fall back to the roster.
  const homeIds = new Set((match.homeTeam?.players || []).map(p => p.id));
  const count = (ids) => ids.reduce((m, id) => m.set(id, (m.get(id) || 0) + 1), new Map());
  const mvp = await prisma.matchReward.findFirst({ where: { matchId: match.id, isMvp: true }, select: { userId: true } });
  await seasonPass.awardMatchPoints({
    matchId: match.id,
    winnerTeamId,
    participants: participants.map(p => ({ ...p, teamId: p.teamId || (homeIds.has(p.id) ? match.homeTeamId : match.awayTeamId) })),
    scorerCounts: count(goalEvents.map(e => e.scorerId).filter(Boolean)),
    assistCounts: count(goalEvents.map(e => e.assistId).filter(Boolean)),
    mvpId: mvp?.userId || null,
  });
  for (const l of levelUps) await seasonPass.awardLevelUps(l.userId, l.from, l.to);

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

/**
 * Instantly simulates and finalizes one match (no live broadcast). Used by
 * the admin "simulate now" button, catch-up after worker downtime, and when
 * GameSettings.liveMatchMinutes is 0. A match already LIVE is fast-forwarded
 * to its final whistle instead.
 */
async function simulateAndPersistMatch(matchId) {
  const match = await prisma.match.findUnique({ where: { id: matchId }, include: MATCH_INCLUDE });

  if (!match) throw Object.assign(new Error("Meciul nu există."), { status: 404 });
  if (match.status === "PLAYED") throw Object.assign(new Error("Meciul a fost deja simulat."), { status: 409 });
  if (match.status === "LIVE") {
    // Lazy require — liveMatchService depends on this module.
    return require("./liveMatchService").finalizeLiveMatch(match.id, { force: true });
  }

  const kick = await runKickoff(match);
  const final = await persistFinalResult(match, kick, "SCHEDULED");
  if (!final) throw Object.assign(new Error("Meciul a fost deja simulat."), { status: 409 });
  return final;
}

/** Instantly simulates every match that is SCHEDULED and whose kickoff time has passed. */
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

module.exports = {
  simulateAndPersistMatch, simulateDueMatches,
  runKickoff, persistFinalResult, isDerbyMatch, MATCH_INCLUDE,
};
