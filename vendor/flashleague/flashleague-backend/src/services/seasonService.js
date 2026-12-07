const prisma = require("../config/db");
const { trackEconomy } = require("./analyticsService");
const { generateRoundRobin, generateKnockoutBracket } = require("../utils/fixtures");
const { generateKickoffTimes, addDays } = require("../utils/matchTimes");
const { getGameSettings } = require("./settingsService");

/** A LIGA edition's prize multiplier (prizePercent / 100; 1 for legacy rows). */
function prizeScale(league) {
  const p = league?.prizePercent;
  return Number.isFinite(p) && p >= 0 ? p / 100 : 1;
}

/** Linear interpolation between settings.leaguePlayerMaxCash (1st place) and ...MinCash (last place). */
function leaguePlayerCash(position, totalTeams, settings) {
  if (totalTeams <= 1) return settings.leaguePlayerMaxCash;
  const t = (position - 1) / (totalTeams - 1);
  return Math.round(settings.leaguePlayerMaxCash - t * (settings.leaguePlayerMaxCash - settings.leaguePlayerMinCash));
}

/**
 * Season statuses that make a season "the current one" — the one players see:
 * ACTIVE while it is played, OFF_SEASON between its close and the start of
 * the next one (its final standings stay on screen meanwhile).
 */
const CURRENT_SEASON_STATUSES = ["ACTIVE", "OFF_SEASON"];

/** The current season (ACTIVE or OFF_SEASON) or null. */
function findCurrentSeason(client = prisma) {
  return client.season.findFirst({ where: { status: { in: CURRENT_SEASON_STATUSES } }, orderBy: { number: "desc" } });
}

/**
 * The current season, lazily creating one if none exists yet — as an
 * OFF_SEASON "pre-season" on a fresh install, so the admin builds the pyramid
 * first and then starts it (startNewSeason activates it in place).
 */
async function getOrCreateCurrentSeason() {
  let season = await findCurrentSeason();
  if (!season) {
    const last = await prisma.season.findFirst({ orderBy: { number: "desc" } });
    season = await prisma.season.create({ data: { number: (last?.number || 0) + 1, status: "OFF_SEASON" } });
  }
  return season;
}

/**
 * The Cupa Națională a LIGA's clubs play in: the country-wide one of the
 * league's season (pyramid) or, failing that, the one tied to this league
 * (seasons from before the pyramid).
 */
async function nationalCupForLeague(client, league) {
  if (league.countryCode && league.seasonId) {
    const cup = await client.league.findFirst({ where: { seasonId: league.seasonId, type: "CUPA_INTERNA", countryCode: league.countryCode } });
    if (cup) return cup;
  }
  return client.league.findFirst({ where: { parentLeagueId: league.id, type: "CUPA_INTERNA" } });
}

/** All seasons, most recent first. */
async function listSeasons() {
  return prisma.season.findMany({ orderBy: { number: "desc" } });
}

/** Every SeasonArchive (with standings + top scorers) for one season number. */
async function getSeasonArchive(seasonNumber) {
  return prisma.seasonArchive.findMany({
    where: { seasonNumber },
    include: {
      standings: { orderBy: { position: "asc" } },
      topScorers: { orderBy: { goals: "desc" } },
    },
    orderBy: { closedAt: "asc" },
  });
}

/** Same computation as GET /leagues/:id/standings — kept in sync deliberately. */
async function computeStandings(leagueId) {
  const league = await prisma.league.findUnique({ where: { id: leagueId }, include: { teams: true } });
  if (!league) return { league: null, standings: [] };
  const playedMatches = await prisma.match.findMany({ where: { leagueId, status: "PLAYED" } });

  const table = Object.fromEntries(
    league.teams.map(t => [t.id, { team: t, mj: 0, v: 0, e: 0, inf: 0, gm: 0, gp: 0, pct: 0 }])
  );
  for (const m of playedMatches) {
    const home = table[m.homeTeamId];
    const away = table[m.awayTeamId];
    if (!home || !away) continue;
    home.mj += 1; away.mj += 1;
    home.gm += m.homeGoals; home.gp += m.awayGoals;
    away.gm += m.awayGoals; away.gp += m.homeGoals;
    if (m.homeGoals > m.awayGoals) { home.v += 1; away.inf += 1; home.pct += 3; }
    else if (m.homeGoals < m.awayGoals) { away.v += 1; home.inf += 1; away.pct += 3; }
    else { home.e += 1; away.e += 1; home.pct += 1; away.pct += 1; }
  }
  const standings = Object.values(table)
    .map(row => ({ ...row, gd: row.gm - row.gp }))
    .sort((a, b) => b.pct - a.pct || b.gd - a.gd || b.gm - a.gm);
  return { league, standings };
}

/** Champion / finalist / semifinalists / quarterfinalists from a knockout cup's matches. */
async function computeCupResults(cupLeagueId) {
  const result = { champion: null, finalist: null, semifinalists: [], quarterfinalists: [] };
  if (!cupLeagueId) return result;

  const matches = await prisma.match.findMany({ where: { leagueId: cupLeagueId } });
  const finalMatch = matches.find(m => m.bracketRound === "F");
  if (!finalMatch || finalMatch.status !== "PLAYED" || !finalMatch.winnerTeamId) return result;

  result.champion = finalMatch.winnerTeamId;
  result.finalist = result.champion === finalMatch.homeTeamId ? finalMatch.awayTeamId : finalMatch.homeTeamId;

  for (const m of matches.filter(x => x.bracketRound === "SF" && x.status === "PLAYED" && x.winnerTeamId)) {
    const loser = m.winnerTeamId === m.homeTeamId ? m.awayTeamId : m.homeTeamId;
    if (loser) result.semifinalists.push(loser);
  }
  for (const m of matches.filter(x => x.bracketRound === "QF" && x.status === "PLAYED" && x.winnerTeamId)) {
    const loser = m.winnerTeamId === m.homeTeamId ? m.awayTeamId : m.homeTeamId;
    if (loser) result.quarterfinalists.push(loser);
  }
  return result;
}

/**
 * League player influence leaderboard: every player ranked by the total
 * Choreography.influence they contributed to that league's matches, tagged
 * with the team they contributed most for. `limit` caps the rows.
 */
async function leaguePlayerInfluenceBoard(leagueId, limit = 50, client = prisma) {
  const grouped = await client.choreography.groupBy({
    by: ["authorId", "teamId"],
    where: { match: { leagueId } },
    _sum: { influence: true },
    _count: { _all: true },
  });

  const byAuthor = new Map();
  for (const g of grouped) {
    const inf = g._sum.influence || 0;
    const cur = byAuthor.get(g.authorId) || { authorId: g.authorId, influence: 0, choreographies: 0, teamId: null, teamInfluence: -1 };
    cur.influence += inf;
    cur.choreographies += g._count._all;
    if (inf > cur.teamInfluence) { cur.teamInfluence = inf; cur.teamId = g.teamId; }
    byAuthor.set(g.authorId, cur);
  }

  const rows = [...byAuthor.values()]
    .filter(r => r.influence > 0)
    .sort((a, b) => b.influence - a.influence)
    .slice(0, limit);
  if (rows.length === 0) return [];

  // Sequential (not Promise.all) so this stays safe when `client` is an
  // interactive-transaction handle inside closeGlobalSeason.
  const users = await client.user.findMany({
    where: { id: { in: rows.map(r => r.authorId) } },
    select: { id: true, firstName: true, lastName: true, nationality: true, level: true },
  });
  const teams = await client.team.findMany({
    where: { id: { in: [...new Set(rows.map(r => r.teamId).filter(Boolean))] } },
    select: { id: true, name: true, colorHex: true, logoUrl: true },
  });
  const userById = Object.fromEntries(users.map(u => [u.id, u]));
  const teamById = Object.fromEntries(teams.map(t => [t.id, t]));

  return rows.map((r, i) => ({
    rank: i + 1,
    user: userById[r.authorId] || null,
    team: teamById[r.teamId] || null,
    influence: r.influence,
    choreographies: r.choreographies,
  }));
}

/**
 * League top-scorers board: goals + assists a player produced WHILE PLAYING
 * FOR a club of the given LIGA, counted across EVERY competition tagged to
 * that LIGA's season (championship, national cup, supercups, continental
 * cups). Attribution is by the club the goal was scored for
 * (MatchEvent.teamId), not the player's current club — a player who
 * transfers mid-season leaves his goals on the old league's board and only
 * his new goals count for the new league. Ranked by goals, then assists.
 * `team` per row = the club he scored the most goals for in this league.
 * Feeds both the public "Marcatori" tab and the season-close Golden Boot
 * (Gheata de Aur) trophy (whose teamId is therefore the winning club).
 * Returns { league, scorers } — league is null for a non-LIGA / unseasoned id.
 */
async function leagueSeasonTopScorers(leagueId, limit = 40, client = prisma) {
  const league = await client.league.findUnique({
    where: { id: leagueId },
    select: { id: true, name: true, flag: true, seasonId: true, seasonNumber: true, type: true, teams: { select: { id: true } } },
  });
  if (!league || league.type !== "LIGA" || !league.seasonId) return { league: null, scorers: [] };

  const seasonLeagues = await client.league.findMany({ where: { seasonId: league.seasonId }, select: { id: true } });
  const seasonLeagueIds = seasonLeagues.map(l => l.id);
  const teamIds = league.teams.map(t => t.id);
  if (teamIds.length === 0) return { league, scorers: [] };

  // Goals scored FOR one of this league's clubs this season. Real players
  // only — bots never rank on the board nor win the Golden Boot.
  const eventWhere = { type: "GOAL", teamId: { in: teamIds }, match: { leagueId: { in: seasonLeagueIds } } };
  const goalRows = await client.matchEvent.groupBy({
    by: ["scorerId", "teamId"],
    where: { ...eventWhere, scorerId: { not: null }, scorer: { isBot: false } },
    _count: { _all: true },
  });
  const assistRows = await client.matchEvent.groupBy({
    by: ["assistId"],
    where: { ...eventWhere, assistId: { not: null }, assistBy: { isBot: false } },
    _count: { _all: true },
  });
  const assistsByUser = Object.fromEntries(assistRows.map(a => [a.assistId, a._count._all]));

  // Fold per-(player, club) rows into one row per player, keeping the club
  // he scored the most for here as the displayed team.
  const byUser = new Map();
  for (const g of goalRows) {
    const n = g._count._all;
    const cur = byUser.get(g.scorerId) || { userId: g.scorerId, goals: 0, teamId: null, teamGoals: -1 };
    cur.goals += n;
    if (n > cur.teamGoals) { cur.teamGoals = n; cur.teamId = g.teamId; }
    byUser.set(g.scorerId, cur);
  }

  const ranked = [...byUser.values()]
    .map(r => ({ ...r, assists: assistsByUser[r.userId] || 0 }))
    .filter(r => r.goals > 0)
    .sort((a, b) => b.goals - a.goals || b.assists - a.assists)
    .slice(0, limit);
  if (ranked.length === 0) return { league, scorers: [] };

  const users = await client.user.findMany({
    where: { id: { in: ranked.map(r => r.userId) } },
    select: { id: true, firstName: true, lastName: true, nationality: true, level: true },
  });
  const userById = Object.fromEntries(users.map(u => [u.id, u]));
  const teams = await client.team.findMany({
    where: { id: { in: [...new Set(ranked.map(r => r.teamId).filter(Boolean))] } },
    select: { id: true, name: true, colorHex: true, logoUrl: true },
  });
  const teamById = Object.fromEntries(teams.map(t => [t.id, t]));

  const scorers = ranked.map((r, i) => {
    const u = userById[r.userId] || null;
    return {
      rank: i + 1,
      user: u ? { id: u.id, firstName: u.firstName, lastName: u.lastName, nationality: u.nationality, level: u.level } : null,
      team: teamById[r.teamId] || null,
      goals: r.goals,
      assists: r.assists,
    };
  });
  return { league, scorers };
}

/**
 * Global team influence leaderboard for a season: teams ranked by the total
 * Choreography.influence their players contributed across every competition
 * tagged to that season. `limit` caps the rows.
 */
async function seasonTeamInfluenceBoard(seasonId, limit = 20, client = prisma) {
  const leagues = await client.league.findMany({ where: { seasonId }, select: { id: true } });
  const leagueIds = leagues.map(l => l.id);
  if (leagueIds.length === 0) return [];

  const grouped = await client.choreography.groupBy({
    by: ["teamId"],
    where: { match: { leagueId: { in: leagueIds } } },
    _sum: { influence: true },
    _count: { _all: true },
    orderBy: { _sum: { influence: "desc" } },
    take: limit,
  });
  const rows = grouped.filter(g => (g._sum.influence || 0) > 0);
  if (rows.length === 0) return [];

  const teams = await client.team.findMany({
    where: { id: { in: rows.map(r => r.teamId) } },
    select: { id: true, name: true, colorHex: true, logoUrl: true },
  });
  const teamById = Object.fromEntries(teams.map(t => [t.id, t]));

  return rows.map((g, i) => ({
    rank: i + 1,
    team: teamById[g.teamId] || null,
    influence: g._sum.influence || 0,
    choreographies: g._count._all,
  }));
}

/**
 * A single team's 1-based position in the season team-influence ranking
 * (same ordering as seasonTeamInfluenceBoard). Returns null if the team has
 * contributed no influence this season.
 */
async function seasonTeamInfluenceRank(seasonId, teamId, client = prisma) {
  const leagues = await client.league.findMany({ where: { seasonId }, select: { id: true } });
  const leagueIds = leagues.map((l) => l.id);
  if (leagueIds.length === 0) return null;

  const grouped = await client.choreography.groupBy({
    by: ["teamId"],
    where: { match: { leagueId: { in: leagueIds } } },
    _sum: { influence: true },
    orderBy: { _sum: { influence: "desc" } },
  });
  const ranked = grouped.filter((g) => (g._sum.influence || 0) > 0);
  const idx = ranked.findIndex((g) => g.teamId === teamId);
  return idx === -1 ? null : idx + 1;
}

/** True once every match created for a league has reached a terminal state (PLAYED). */
async function isLeagueFullyPlayed(leagueId) {
  const count = await prisma.match.count({ where: { leagueId, status: { not: "PLAYED" } } });
  return count === 0;
}

/** Readiness for a single LIGA: itself + its Cupa Internă (if any) must be fully played. */
async function leagueReadiness(league) {
  const matchCount = await prisma.match.count({ where: { leagueId: league.id } });
  if (matchCount === 0) return { ready: false, reason: "Liga nu are meciuri generate." };

  const ligaDone = await isLeagueFullyPlayed(league.id);
  if (!ligaDone) return { ready: false, reason: "Mai sunt meciuri de campionat nejucate." };

  const internalCup = await nationalCupForLeague(prisma, league);
  if (internalCup) {
    const cupDone = await isLeagueFullyPlayed(internalCup.id);
    if (!cupDone) return { ready: false, reason: "Mai sunt meciuri de Cupă Națională nejucate." };
  }

  return { ready: true, internalCupId: internalCup?.id || null };
}

/**
 * Readiness for ending the CURRENT global season: every active LIGA (and
 * its Cupa Internă) must be fully played. Cupa Campionilor / Cupa
 * Internațională from a *previous* season don't block this — they're
 * generated fresh at the end of this one.
 */
async function globalSeasonReadiness() {
  const season = await getOrCreateCurrentSeason();
  // Already closed: nothing to close until the next season has been started.
  if (season.status === "OFF_SEASON") return { season, offSeason: true, ready: false, leagues: [] };
  const ligas = await prisma.league.findMany({ where: { seasonId: season.id, type: "LIGA", status: "ACTIVE" } });

  const leagues = [];
  let allReady = true;
  for (const l of ligas) {
    const r = await leagueReadiness(l);
    if (!r.ready) allReady = false;
    leagues.push({ id: l.id, name: l.name, ready: r.ready, reason: r.reason || null });
  }

  return { season, ready: allReady && ligas.length > 0, leagues };
}

/** Shared knockout-league builder used by the internal cup and the two season-wide continental cups. */
async function buildKnockoutLeague(tx, { name, type, flag, countryCode, seasonId, seasonNumber, parentLeagueId, teamIds, startDate, hours, daysBetweenRounds }) {
  const { preliminaryMatches, mainRounds } = generateKnockoutBracket(teamIds);
  if (mainRounds.length === 0) return null;

  const cupLeague = await tx.league.create({
    data: {
      name, type, flag: flag || null, countryCode: countryCode || null,
      season: `Sezon ${seasonNumber}`, seasonId, seasonNumber, status: "ACTIVE", parentLeagueId: parentLeagueId || null,
    },
  });

  let roundIndex = 0;
  let prelimIds = [];
  if (preliminaryMatches.length > 0) {
    const day = addDays(startDate, roundIndex * daysBetweenRounds);
    const kickoffs = generateKickoffTimes(day, preliminaryMatches.length, hours);
    for (let i = 0; i < preliminaryMatches.length; i++) {
      const m = await tx.match.create({
        data: {
          leagueId: cupLeague.id, round: roundIndex + 1, bracketRound: "PRELIMINARY",
          homeTeamId: preliminaryMatches[i].home, awayTeamId: preliminaryMatches[i].away,
          scheduledAt: kickoffs[i], status: "SCHEDULED",
        },
      });
      prelimIds.push(m.id);
    }
    roundIndex++;
  }

  let previousRoundIds = null;
  for (let ri = 0; ri < mainRounds.length; ri++) {
    const { name: roundName, matches } = mainRounds[ri];
    const day = addDays(startDate, roundIndex * daysBetweenRounds);
    const kickoffs = generateKickoffTimes(day, matches.length, hours);
    const createdIds = [];

    for (let i = 0; i < matches.length; i++) {
      let homeTeamId = null, awayTeamId = null;
      if (ri === 0) {
        homeTeamId = typeof matches[i].home === "string" ? matches[i].home : null;
        awayTeamId = typeof matches[i].away === "string" ? matches[i].away : null;
      }
      const created = await tx.match.create({
        data: {
          leagueId: cupLeague.id, round: roundIndex + 1, bracketRound: roundName,
          homeTeamId, awayTeamId, scheduledAt: kickoffs[i], status: "SCHEDULED",
        },
      });
      createdIds.push(created.id);

      if (ri === 0) {
        const home = matches[i].home, away = matches[i].away;
        if (home && typeof home === "object") await tx.match.update({ where: { id: prelimIds[home.fromPreliminary] }, data: { nextMatchId: created.id, nextMatchSlot: "HOME" } });
        if (away && typeof away === "object") await tx.match.update({ where: { id: prelimIds[away.fromPreliminary] }, data: { nextMatchId: created.id, nextMatchSlot: "AWAY" } });
      }
    }

    if (previousRoundIds) {
      for (let i = 0; i < previousRoundIds.length; i++) {
        const nextIdx = Math.floor(i / 2);
        const slot = i % 2 === 0 ? "HOME" : "AWAY";
        await tx.match.update({ where: { id: previousRoundIds[i] }, data: { nextMatchId: createdIds[nextIdx], nextMatchSlot: slot } });
      }
    }

    previousRoundIds = createdIds;
    roundIndex++;
  }

  return cupLeague;
}

/**
 * Top scorers (+ assists) across the given league ids, ranked by goals.
 * Used both for a LIGA's own archive and a knockout cup's archive — the
 * caller decides the scope (e.g. [league.id] vs [league.id, internalCupId]).
 */
async function buildTopScorers(tx, leagueIds, take = 10) {
  if (!leagueIds.length) return [];

  const goalEvents = await tx.matchEvent.groupBy({
    by: ["scorerId"],
    where: { type: "GOAL", match: { leagueId: { in: leagueIds } }, scorerId: { not: null }, scorer: { isBot: false } },
    _count: { scorerId: true },
  });
  const assistEvents = await tx.matchEvent.groupBy({
    by: ["assistId"],
    where: { type: "GOAL", match: { leagueId: { in: leagueIds } }, assistId: { not: null }, assistBy: { isBot: false } },
    _count: { assistId: true },
  });
  const assistsByPlayer = Object.fromEntries(assistEvents.map(a => [a.assistId, a._count.assistId]));

  const ranked = goalEvents
    .map(g => ({ userId: g.scorerId, goals: g._count.scorerId, assists: assistsByPlayer[g.scorerId] || 0 }))
    .sort((a, b) => b.goals - a.goals || b.assists - a.assists)
    .slice(0, take);
  if (!ranked.length) return [];

  const users = await tx.user.findMany({ where: { id: { in: ranked.map(r => r.userId) } }, select: { id: true, firstName: true, lastName: true, teamId: true } });
  const userById = Object.fromEntries(users.map(u => [u.id, u]));
  const teams = await tx.team.findMany({ where: { id: { in: [...new Set(users.map(u => u.teamId).filter(Boolean))] } }, select: { id: true, name: true } });
  const teamNameById = Object.fromEntries(teams.map(t => [t.id, t.name]));

  return ranked.map(r => {
    const u = userById[r.userId];
    return {
      userId: r.userId,
      playerName: u ? `${u.firstName} ${u.lastName}` : "—",
      teamId: u?.teamId || null,
      teamName: u?.teamId ? (teamNameById[u.teamId] || "—") : "—",
      goals: r.goals,
      assists: r.assists,
    };
  });
}

/**
 * Creates the immutable SeasonArchive snapshot for one closed competition.
 * Idempotent — a repeat call (same seasonNumber + leagueId) is a no-op,
 * guarded by SeasonArchive's unique constraint.
 */
async function archiveCompetition(tx, { seasonNumber, league, championTeamId, championTeamName, standingsRows, topScorers, tier = null }) {
  try {
    return await tx.seasonArchive.create({
      data: {
        seasonNumber, leagueId: league.id, leagueName: league.name, leagueType: league.type,
        tier, countryCode: league.countryCode || null,
        championTeamId: championTeamId || null, championTeamName: championTeamName || null,
        standings: { create: standingsRows },
        topScorers: { create: topScorers },
      },
    });
  } catch (err) {
    if (err.code === "P2002") return null;
    throw err;
  }
}

/** Awards LIGA + Cupa Internă trophies, prize money, and season archives for one league; returns its standings + cup result for the caller to fold into the global qualification pool. */
async function closeOneLeague(tx, league, internalCupId, settings) {
  const { standings } = await computeStandings(league.id);
  const totalTeams = standings.length;
  const cupResults = await computeCupResults(internalCupId);
  const now = new Date();
  const seasonNumber = league.seasonNumber || 0;
  const teamNameById = Object.fromEntries(standings.map(r => [r.team.id, r.team.name]));
  const division = league.divisionId ? await tx.division.findUnique({ where: { id: league.divisionId } }) : null;
  const tier = division ? division.tier : null;
  // Lower divisions pay a share of the base prizes (League.prizePercent,
  // snapshotted from the division when the season started).
  const scale = prizeScale(league);

  for (let i = 0; i < standings.length; i++) {
    const pos = i + 1;
    const teamId = standings[i].team.id;
    // Same places as the stored qualification (closeSeason): the first
    // `qualifyChampionsSlots` (champion included) go to the Champions Cup,
    // the next `qualifyInternationalSlots` to the International Cup.
    const cl = league.qualifyChampionsSlots;
    const ic = league.qualifyInternationalSlots;
    let teamPrize = 0;
    if (pos === 1) teamPrize = settings.leagueWinnerTeamPrize;
    else if (pos <= cl) teamPrize = settings.championsQualifyTeamPrize;
    else if (pos <= cl + ic) teamPrize = settings.internationalQualifyTeamPrize;
    teamPrize = Math.round(teamPrize * scale);

    if (teamPrize > 0) await tx.team.update({ where: { id: teamId }, data: { budget: { increment: teamPrize } } });

    // Prize money goes to real players only.
    const roster = await tx.user.findMany({ where: { teamId, status: "ACTIVE", isBot: false } });
    let playerCash = leaguePlayerCash(pos, totalTeams, settings);
    if (pos === 1) playerCash += settings.leagueWinnerPlayerBonus;
    playerCash = Math.round(playerCash * scale);
    for (const p of roster) {
      await tx.user.update({ where: { id: p.id }, data: { cash: { increment: playerCash } } });
    }
    const realPlayers = roster.filter(p => !p.isBot).length;
    if (realPlayers) trackEconomy("LEAGUE_PRIZE", { cash: playerCash * realPlayers });
  }

  const championTeamId = standings[0]?.team.id;
  if (championTeamId) {
    const trophy = await tx.trophy.create({
      data: { seasonNumber, competitionType: "LIGA", competitionName: league.name, countryCode: league.flag || null, teamId: championTeamId },
    });
    const roster = await tx.user.findMany({ where: { teamId: championTeamId, status: "ACTIVE", isBot: false } });
    for (const p of roster) await tx.trophyPlayer.create({ data: { trophyId: trophy.id, userId: p.id } });
    await tx.post.create({
      data: {
        teamId: championTeamId, type: "TROPHY", trophyId: trophy.id,
        text: `${standings[0].team.name} a câștigat ${league.name}! 🏆`,
      },
    });
  }

  await tx.league.update({ where: { id: league.id }, data: { status: "FINISHED", closedAt: now, winnerTeamId: championTeamId || null } });

  const ligaStandingsRows = standings.map((row, i) => ({
    position: i + 1, teamId: row.team.id, teamName: row.team.name,
    played: row.mj, wins: row.v, draws: row.e, losses: row.inf,
    goalsFor: row.gm, goalsAgainst: row.gp, points: row.pct,
  }));
  const ligaTopScorers = await buildTopScorers(tx, [league.id]);
  await archiveCompetition(tx, {
    seasonNumber, league, championTeamId, championTeamName: championTeamId ? teamNameById[championTeamId] : null,
    standingsRows: ligaStandingsRows, topScorers: ligaTopScorers, tier,
  });

  // The Cupa Internă trophy, prize money, TROPHY post, FINISHED status and
  // archive are all handled the moment its final is played
  // (awardCupTrophyAtFinal), so by the time we get here it's already closed.
  // We only still need its per-team placement label for the season record.
  const cupResultByTeam = {};
  if (internalCupId) {
    if (cupResults.champion) cupResultByTeam[cupResults.champion] = "WINNER";
    if (cupResults.finalist) cupResultByTeam[cupResults.finalist] = "FINALIST";
    for (const t of cupResults.semifinalists) cupResultByTeam[t] = "SEMIFINALIST";
    for (const t of cupResults.quarterfinalists) cupResultByTeam[t] = "QUARTERFINALIST";
  }

  // Season records — one per team that was in this league.
  for (let i = 0; i < standings.length; i++) {
    const row = standings[i];
    const teamId = row.team.id;
    const leagueIds = internalCupId ? [league.id, internalCupId] : [league.id];
    const influenceAgg = await tx.choreography.aggregate({
      _sum: { influence: true },
      where: { teamId, match: { leagueId: { in: leagueIds } } },
    });
    const starRow = await tx.choreography.groupBy({
      by: ["authorId"],
      where: { teamId, match: { leagueId: { in: leagueIds } } },
      _sum: { influence: true },
      orderBy: { _sum: { influence: "desc" } },
      take: 1,
    });
    let starPlayerName = null;
    if (starRow.length) {
      const star = await tx.user.findUnique({ where: { id: starRow[0].authorId } });
      starPlayerName = star ? `${star.firstName} ${star.lastName}` : null;
    }

    const recordData = {
      finalPosition: i + 1, totalInfluence: influenceAgg._sum.influence || 0,
      starPlayerId: starRow[0]?.authorId || null, starPlayerName,
      cupResult: cupResultByTeam[teamId] || null,
      points: row.pct, wins: row.v, draws: row.e, losses: row.inf, goalsFor: row.gm, goalsAgainst: row.gp,
      divisionId: league.divisionId || null, tier,
    };

    await tx.teamSeasonRecord.upsert({
      where: { seasonNumber_teamId: { seasonNumber, teamId } },
      create: { seasonNumber, leagueId: league.id, leagueName: league.name, teamId, ...recordData },
      update: recordData,
    });
  }

  return {
    standings,
    champions: standings.slice(0, league.qualifyChampionsSlots + 1),
    championTeamId: championTeamId || null,
    cupChampionId: cupResults.champion || null,
  };
}

/**
 * Creates this season's LIGA edition of one pyramid Division: its clubs (the
 * teams whose divisionId points at it — reassigned as their current
 * `leagueId`), the division's rules (kickoff window, days between rounds,
 * tur-retur, continental slots) and the full round-robin fixture list from
 * `startDate`. The national cup is created separately, per country.
 * `activeDivisions` (every active division) decides the effective promotion
 * / relegation places snapshotted on the edition: none without a division
 * above / below, never more than the clubs available (same rule as closeSeason).
 */
async function createLeagueForDivision(tx, division, teamIds, season, startDate, activeDivisions = []) {
  const n = teamIds.length;
  const hasAbove = activeDivisions.some(d => d.countryCode === division.countryCode && d.tier === division.tier - 1);
  const hasBelow = activeDivisions.some(d => d.countryCode === division.countryCode && d.tier === division.tier + 1);
  const promotionSlots = hasAbove ? Math.min(division.promotionSlots, n) : 0;
  const relegationSlots = hasBelow ? Math.min(division.relegationSlots, n - promotionSlots) : 0;
  const league = await tx.league.create({
    data: {
      name: division.name, type: "LIGA", season: `Sezon ${season.number}`,
      flag: division.flag || null, divisionId: division.id, countryCode: division.countryCode,
      seasonId: season.id, seasonNumber: season.number, status: "ACTIVE", startDate,
      matchDayStartHour: division.matchDayStartHour, matchDayEndHour: division.matchDayEndHour,
      daysBetweenRounds: division.daysBetweenRounds, doubleRoundRobin: division.doubleRoundRobin,
      qualifyChampionsSlots: division.qualifyChampionsSlots, qualifyInternationalSlots: division.qualifyInternationalSlots,
      tier: division.tier, promotionSlots, relegationSlots, prizePercent: division.prizePercent,
      teams: { connect: teamIds.map(id => ({ id })) },
    },
  });

  const rounds = generateRoundRobin(teamIds, { doubleRound: league.doubleRoundRobin });
  const hours = { startHour: league.matchDayStartHour, endHour: league.matchDayEndHour };
  const matchesToCreate = [];
  rounds.forEach((roundPairs, roundIndex) => {
    const day = addDays(startDate, roundIndex * league.daysBetweenRounds);
    const kickoffs = generateKickoffTimes(day, roundPairs.length, hours);
    roundPairs.forEach((pair, i) => {
      matchesToCreate.push({ leagueId: league.id, round: roundIndex + 1, homeTeamId: pair.home, awayTeamId: pair.away, scheduledAt: kickoffs[i], status: "SCHEDULED" });
    });
  });
  if (matchesToCreate.length) await tx.match.createMany({ data: matchesToCreate });
  return league;
}

/**
 * STEP 1 of the season rollover — closes the CURRENT season. Every active
 * LIGA (and its national cup) must already be fully played (readiness). For
 * every LIGA: trophies, prize money, archives, season records. Then, from the
 * final standings:
 *   - continental qualification (each league's qualify*Slots, counted from
 *     1st place) is stored on TeamSeasonRecord.qualification;
 *   - pyramid movement: the top `promotionSlots` of a division go up to the
 *     active division one tier above (same country), the bottom
 *     `relegationSlots` go down to the one below — Team.divisionId moves,
 *     TeamSeasonRecord.movement records it.
 * The season becomes OFF_SEASON: no new season, no fixtures yet. The admin
 * may now reshape the pyramid, then calls startNewSeason().
 */
async function closeSeason() {
  const readiness = await globalSeasonReadiness();
  if (readiness.offSeason) {
    throw Object.assign(new Error(`Sezonul ${readiness.season.number} este deja încheiat. Pornește sezonul nou din Piramidă.`), { status: 409 });
  }
  if (!readiness.ready) {
    const blocking = readiness.leagues.filter(l => !l.ready).map(l => l.name).join(", ");
    throw Object.assign(new Error(`Nu toate campionatele sezonului au fost încheiate: ${blocking || "niciun campionat activ"}.`), { status: 409 });
  }

  const settings = await getGameSettings();
  const season = readiness.season;
  const ligas = await prisma.league.findMany({ where: { seasonId: season.id, type: "LIGA", status: "ACTIVE" } });

  // Safety net: every national cup should already have been decided when its
  // final was played, but award any that predates that hook before we close.
  for (const league of ligas) {
    const cup = await nationalCupForLeague(prisma, league);
    if (cup && cup.status !== "FINISHED") await awardCupTrophyAtFinal(cup);
  }

  const summary = {
    closedSeason: season.number, leaguesClosed: ligas.length,
    promoted: [], relegated: [], championsQualified: 0, internationalQualified: 0,
  };

  await prisma.$transaction(async (tx) => {
    const closed = [];
    for (const league of ligas) {
      const cup = await nationalCupForLeague(tx, league);
      const { standings } = await closeOneLeague(tx, league, cup?.id || null, settings);
      // Top-3 player influence leaderboard prizes + Golden Boot for this league.
      await awardLeagueInfluencePrizes(tx, league);
      await awardLeagueTopScorerTrophy(tx, league);
      closed.push({ league, teamIds: standings.map(r => r.team.id) });
    }

    const divisions = await tx.division.findMany({ where: { active: true } });
    const divisionById = Object.fromEntries(divisions.map(d => [d.id, d]));
    const divisionAt = (countryCode, tier) => divisions.find(d => d.countryCode === countryCode && d.tier === tier) || null;

    for (const { league, teamIds } of closed) {
      const n = teamIds.length;
      const cl = league.qualifyChampionsSlots;
      const ic = league.qualifyInternationalSlots;
      const champions = new Set(teamIds.slice(0, cl));
      const international = new Set(teamIds.slice(cl, cl + ic));

      const division = league.divisionId ? divisionById[league.divisionId] || null : null;
      const above = division ? divisionAt(division.countryCode, division.tier - 1) : null;
      const below = division ? divisionAt(division.countryCode, division.tier + 1) : null;
      const up = above ? Math.min(division.promotionSlots, n) : 0;
      const down = below ? Math.min(division.relegationSlots, n - up) : 0;
      const promoted = new Set(teamIds.slice(0, up));
      const relegated = new Set(down ? teamIds.slice(n - down) : []);

      for (const teamId of teamIds) {
        const movement = promoted.has(teamId) ? "PROMOTED" : relegated.has(teamId) ? "RELEGATED" : "STAYED";
        const qualification = champions.has(teamId) ? "CHAMPIONS" : international.has(teamId) ? "INTERNATIONAL" : null;
        await tx.teamSeasonRecord.update({
          where: { seasonNumber_teamId: { seasonNumber: league.seasonNumber || 0, teamId } },
          data: { movement, qualification },
        });
        const nextDivisionId = movement === "PROMOTED" ? above.id : movement === "RELEGATED" ? below.id : league.divisionId;
        await tx.team.update({ where: { id: teamId }, data: { divisionId: nextDivisionId || null } });
        if (movement === "PROMOTED") summary.promoted.push({ teamId, from: division.name, to: above.name });
        if (movement === "RELEGATED") summary.relegated.push({ teamId, from: division.name, to: below.name });
        if (qualification === "CHAMPIONS") summary.championsQualified++;
        if (qualification === "INTERNATIONAL") summary.internationalQualified++;
      }
    }

    // Top-3 global team influence leaderboard prizes (across every competition this season).
    await awardGlobalTeamInfluencePrizes(tx, season);
    await require("./authorityService").awardSeasonAuthorityBonus(tx);

    await tx.season.update({ where: { id: season.id }, data: { status: "OFF_SEASON", closedAt: new Date() } });
    // The season's pass ends with it; unclaimed levels move to the dashboard rewards.
    await tx.seasonPass.updateMany({ where: { status: "ACTIVE" }, data: { status: "CLOSED", closedAt: new Date() } });
  // One long interactive transaction doing hundreds of sequential round-trips;
  // against a remote DB (Render -> Neon) 30s was not enough and Prisma then
  // reports "Transaction not found" on the next query. Give it real headroom.
  }, { maxWait: 15000, timeout: 180000 });

  const names = await prisma.team.findMany({
    where: { id: { in: [...summary.promoted, ...summary.relegated].map(m => m.teamId) } },
    select: { id: true, name: true },
  });
  const nameById = Object.fromEntries(names.map(t => [t.id, t.name]));
  for (const m of [...summary.promoted, ...summary.relegated]) m.teamName = nameById[m.teamId] || "—";
  return summary;
}

/**
 * STEP 2 of the season rollover — starts the next season from the pyramid as
 * the admin left it in the off-season. Only from OFF_SEASON, and only when
 * the pyramid is valid (pyramidService.validatePyramid). Creates:
 *   - one LIGA per active Division, with the clubs whose divisionId points at
 *     it (clubs outside every active division sit the season out);
 *   - one Cupa Națională per country, with every club of every division of
 *     that country, all entering in the first round;
 *   - Cupa Campionilor / Cupa Internațională from the qualifications stored
 *     at close, and the national / international supercups.
 * A pre-season (OFF_SEASON season that never had leagues — a fresh install)
 * is activated in place; otherwise season N+1 is created and N is FINISHED.
 * `startDate` defaults to tomorrow 00:00.
 */
async function startNewSeason({ startDate: startOverride = null } = {}) {
  const season = await prisma.season.findFirst({ where: { status: { in: CURRENT_SEASON_STATUSES } }, orderBy: { number: "desc" } });
  if (!season || season.status !== "OFF_SEASON") {
    throw Object.assign(new Error("Sezonul nou se poate porni doar în intersezon, după încheierea sezonului curent."), { status: 409 });
  }
  const { errors } = await require("./pyramidService").validatePyramid();
  if (errors.length) throw Object.assign(new Error(`Piramida nu este validă: ${errors.join(" ")}`), { status: 409 });

  const settings = await getGameSettings();
  const preSeason = (await prisma.league.count({ where: { seasonId: season.id } })) === 0;
  const divisions = await prisma.division.findMany({
    where: { active: true },
    include: { teams: { select: { id: true }, orderBy: { name: "asc" } } },
    orderBy: [{ countryCode: "asc" }, { tier: "asc" }],
  });

  const result = {
    closedSeason: preSeason ? null : season.number,
    nextSeason: preSeason ? season.number : season.number + 1,
    leaguesContinued: [], nationalCups: [], nationalSupercups: [],
    championsCup: null, internationalCup: null, internationalSupercup: null,
  };

  await prisma.$transaction(async (tx) => {
    const target = preSeason
      ? await tx.season.update({ where: { id: season.id }, data: { status: "ACTIVE", startedAt: new Date() } })
      : await tx.season.create({ data: { number: season.number + 1, status: "ACTIVE" } });

    const startDate = startOverride ? new Date(startOverride) : new Date();
    startDate.setHours(0, 0, 0, 0);
    if (!startOverride) startDate.setDate(startDate.getDate() + 1);
    const hours = { startHour: settings.cupMatchDayStartHour, endHour: settings.cupMatchDayEndHour };

    // Clubs outside every active division sit this season out.
    await tx.team.updateMany({
      where: { OR: [{ divisionId: null }, { divisionId: { notIn: divisions.map(d => d.id) } }] },
      data: { leagueId: null },
    });

    // One LIGA per active division, grouped by country (tier order).
    const byCountry = new Map();
    for (const division of divisions) {
      const teamIds = division.teams.map(t => t.id);
      const league = await createLeagueForDivision(tx, division, teamIds, target, startDate, divisions);
      result.leaguesContinued.push({ id: league.id, name: league.name });
      if (!byCountry.has(division.countryCode)) byCountry.set(division.countryCode, []);
      byCountry.get(division.countryCode).push({ division, league, teamIds });
    }

    // Cupa Națională — one per country, every club of every division. Its
    // first round lands on the day of the top league's round
    // `nationalCupStartRound`, then one round per day.
    const topLeagueByCountry = new Map();
    for (const [countryCode, entries] of byCountry) {
      const top = entries[0];
      topLeagueByCountry.set(countryCode, top);
      const cupStartDay = addDays(startDate, (settings.nationalCupStartRound - 1) * top.league.daysBetweenRounds);
      const cup = await buildKnockoutLeague(tx, {
        name: `Cupa Națională — ${require("./pyramidService").countryDisplayName(top.division) || top.league.name}`, type: "CUPA_INTERNA",
        flag: top.league.flag || null, countryCode,
        seasonId: target.id, seasonNumber: target.number, parentLeagueId: top.league.id,
        teamIds: entries.flatMap(e => e.teamIds), startDate: cupStartDay, hours, daysBetweenRounds: 1,
      });
      if (cup) result.nationalCups.push({ id: cup.id, name: cup.name });
    }

    if (!preSeason) {
      // Continental cups from the qualifications stored at close.
      const continentalStartDay = addDays(startDate, settings.continentalCupStartRound - 1);
      const qualified = await tx.teamSeasonRecord.findMany({
        where: { seasonNumber: season.number, qualification: { not: null } },
        orderBy: [{ finalPosition: "asc" }, { leagueName: "asc" }],
        select: { teamId: true, qualification: true },
      });
      const championsPool = qualified.filter(q => q.qualification === "CHAMPIONS").map(q => q.teamId);
      const internationalPool = qualified.filter(q => q.qualification === "INTERNATIONAL").map(q => q.teamId);
      if (championsPool.length >= 2) {
        const cup = await buildKnockoutLeague(tx, {
          name: `Cupa Campionilor — Sezonul ${target.number}`, type: "CUPA_CAMPIONILOR", flag: "INT",
          seasonId: target.id, seasonNumber: target.number, teamIds: championsPool,
          startDate: continentalStartDay, hours, daysBetweenRounds: 1,
        });
        if (cup) result.championsCup = { id: cup.id, name: cup.name };
      }
      if (internationalPool.length >= 2) {
        const cup = await buildKnockoutLeague(tx, {
          name: `Cupa Internațională — Sezonul ${target.number}`, type: "CUPA_INTERNATIONALA", flag: "INT",
          seasonId: target.id, seasonNumber: target.number, teamIds: internationalPool,
          startDate: continentalStartDay, hours, daysBetweenRounds: 1,
        });
        if (cup) result.internationalCup = { id: cup.id, name: cup.name };
      }

      // Supercupa Națională per country: last season's top-flight champion vs
      // its Cupa Națională winner (league runner-up when they're the same
      // club or there was no cup winner). Countries new to the pyramid skip it.
      const pendingNationalSupercups = [];
      for (const [countryCode, top] of topLeagueByCountry) {
        const archive = await tx.seasonArchive.findFirst({
          where: { seasonNumber: season.number, leagueType: "LIGA", countryCode },
          orderBy: { tier: "asc" },
          include: { standings: { orderBy: { position: "asc" }, take: 2 } },
        });
        const championTeamId = archive?.championTeamId || null;
        if (!championTeamId) continue;
        const cup = await tx.league.findFirst({ where: { seasonId: season.id, type: "CUPA_INTERNA", countryCode }, select: { winnerTeamId: true } });
        const cupWinner = cup?.winnerTeamId || null;
        const opponent = cupWinner && cupWinner !== championTeamId ? cupWinner : (archive.standings[1]?.teamId || null);
        if (opponent && opponent !== championTeamId) pendingNationalSupercups.push({ league: top.league, division: top.division, countryCode, teamIds: [championTeamId, opponent] });
      }

      // Supercupa Internațională: last season's Cupa Campionilor winner vs its
      // Cupa Internațională winner (skipped if either didn't run or one club won both).
      const closingContinental = await tx.league.findMany({
        where: { seasonId: season.id, type: { in: ["CUPA_CAMPIONILOR", "CUPA_INTERNATIONALA"] } },
        select: { type: true, winnerTeamId: true },
      });
      const clWinner = closingContinental.find(l => l.type === "CUPA_CAMPIONILOR")?.winnerTeamId || null;
      const icWinner = closingContinental.find(l => l.type === "CUPA_INTERNATIONALA")?.winnerTeamId || null;
      const hasIntlSupercup = !!(clWinner && icWinner && clWinner !== icWinner);

      // Supercup days: the National one on day D, the International one on
      // D + 1, and neither day may share the calendar with another cup — only
      // league rounds may run alongside. D starts at `supercupDay` and moves
      // later until both days are free of other cup matches.
      const busyCupDays = await cupMatchDayIndexes(tx, target.id, startDate);
      let supercupDayIndex = Math.max(0, settings.supercupDay - 1);
      while (busyCupDays.has(supercupDayIndex) || (hasIntlSupercup && busyCupDays.has(supercupDayIndex + 1))) supercupDayIndex++;
      const nationalSupercupDay = addDays(startDate, supercupDayIndex);
      const internationalSupercupDay = addDays(startDate, supercupDayIndex + 1);

      for (const p of pendingNationalSupercups) {
        const supercup = await buildKnockoutLeague(tx, {
          name: `Supercupa Națională — ${require("./pyramidService").countryDisplayName(p.division) || p.league.name}`, type: "SUPERCUPA_NATIONALA",
          flag: p.league.flag || null, countryCode: p.countryCode,
          seasonId: target.id, seasonNumber: target.number, parentLeagueId: p.league.id,
          teamIds: p.teamIds, startDate: nationalSupercupDay, hours, daysBetweenRounds: 1,
        });
        if (supercup) result.nationalSupercups.push({ id: supercup.id, name: supercup.name });
      }

      if (hasIntlSupercup) {
        const supercup = await buildKnockoutLeague(tx, {
          name: `Supercupa Internațională — Sezonul ${target.number}`, type: "SUPERCUPA_INTERNATIONALA", flag: "INT",
          seasonId: target.id, seasonNumber: target.number, teamIds: [clWinner, icWinner],
          startDate: internationalSupercupDay, hours, daysBetweenRounds: 1,
        });
        if (supercup) result.internationalSupercup = { id: supercup.id, name: supercup.name };
      }

      await tx.season.update({ where: { id: season.id }, data: { status: "FINISHED" } });
    }
  }, { maxWait: 15000, timeout: 180000 });

  // The new season's Season Pass, from the admin's reward template. A failure
  // here must not undo the season start: the admin can launch it by hand.
  try {
    const started = await prisma.season.findFirst({ where: { status: "ACTIVE" }, orderBy: { number: "desc" } });
    const pass = await require("./seasonPassService").launchPassForSeason(started);
    result.seasonPass = { id: pass.id, seasonNumber: pass.seasonNumber };
  } catch (err) {
    console.error("Season Pass: nu s-a putut lansa pass-ul sezonului nou:", err.message);
    result.seasonPass = null;
  }

  return result;
}

/** Knockout competitions that are decided when their final is played (not at season close). */
const CUP_TYPES = ["CUPA_INTERNA", "CUPA_CAMPIONILOR", "CUPA_INTERNATIONALA", "SUPERCUPA_NATIONALA", "SUPERCUPA_INTERNATIONALA"];

/** Prize tiers for a cup whose final just finished, given resolved cupResults + settings. */
function cupPrizeTiers(type, cupResults, settings) {
  if (type === "SUPERCUPA_NATIONALA" || type === "SUPERCUPA_INTERNATIONALA") {
    const isNational = type === "SUPERCUPA_NATIONALA";
    return [
      {
        teamIds: cupResults.champion ? [cupResults.champion] : [],
        team: isNational ? settings.nationalSupercupWinnerTeamPrize : settings.internationalSupercupWinnerTeamPrize,
        player: isNational ? settings.nationalSupercupWinnerPlayerBonus : settings.internationalSupercupWinnerPlayerBonus,
      },
    ];
  }
  if (type === "CUPA_INTERNA") {
    return [
      { teamIds: cupResults.champion ? [cupResults.champion] : [], team: settings.cupWinnerTeamPrize, player: settings.cupFinalistPlayerPrize + settings.cupWinnerPlayerBonus },
      { teamIds: cupResults.finalist ? [cupResults.finalist] : [], team: settings.cupFinalistTeamPrize, player: settings.cupFinalistPlayerPrize },
      { teamIds: cupResults.semifinalists, team: settings.cupSemifinalistTeamPrize, player: settings.cupSemifinalistPlayerPrize },
      { teamIds: cupResults.quarterfinalists, team: settings.cupQuarterfinalistTeamPrize, player: settings.cupQuarterfinalistPlayerPrize },
    ];
  }
  const isChampions = type === "CUPA_CAMPIONILOR";
  return [
    {
      teamIds: cupResults.champion ? [cupResults.champion] : [],
      team: isChampions ? settings.championsCupWinnerTeamPrize : settings.internationalCupWinnerTeamPrize,
      player: isChampions ? settings.championsCupWinnerPlayerBonus : settings.internationalCupWinnerPlayerBonus,
    },
  ];
}

/**
 * Awards the trophy + prize money + TROPHY feed post + season archive for a
 * knockout cup whose FINAL has just been played, and marks the cup FINISHED.
 * Covers all three cups — Cupa Internă, Cupa Campionilor, Cupa Internațională
 * — the moment their final completes (called from matchService.js after a
 * bracketRound "F" match is persisted), NOT at season close. The
 * championship (LIGA) is still decided at season close.
 *
 * Idempotent: `status === "FINISHED"` short-circuits a repeat call, and the
 * SeasonArchive unique (seasonNumber, leagueId) guards the rest. No-op while
 * the final has no winner yet.
 */
async function awardCupTrophyAtFinal(league) {
  if (!CUP_TYPES.includes(league.type)) return;
  if (league.status === "FINISHED") return;

  const cupResults = await computeCupResults(league.id);
  if (!cupResults.champion) return;

  const seasonNumber = league.seasonNumber || 0;

  // Already awarded once (e.g. under the old code path, or a re-run): just
  // make sure the competition is marked closed and stop — never re-pay.
  const existingTrophy = await prisma.trophy.findFirst({
    where: { competitionType: league.type, seasonNumber, teamId: cupResults.champion },
  });
  if (existingTrophy) {
    await prisma.league.update({
      where: { id: league.id },
      data: { status: "FINISHED", closedAt: new Date(), winnerTeamId: cupResults.champion },
    });
    return;
  }

  const settings = await getGameSettings();
  const tiers = cupPrizeTiers(league.type, cupResults, settings);

  try {
    await prisma.$transaction(async (tx) => {
      for (const tier of tiers) {
        for (const teamId of tier.teamIds) {
          if (tier.team > 0) await tx.team.update({ where: { id: teamId }, data: { budget: { increment: tier.team } } });
          if (tier.player > 0) {
            const roster = await tx.user.findMany({ where: { teamId, status: "ACTIVE", isBot: false }, select: { id: true, isBot: true } });
            for (const p of roster) await tx.user.update({ where: { id: p.id }, data: { cash: { increment: tier.player } } });
            const realPlayers = roster.filter(p => !p.isBot).length;
            if (realPlayers) trackEconomy("CUP_PRIZE", { cash: tier.player * realPlayers });
          }
        }
      }

      const winnerTeam = await tx.team.findUnique({ where: { id: cupResults.champion } });
      const trophy = await tx.trophy.create({
        data: { seasonNumber, competitionType: league.type, competitionName: league.name, countryCode: league.flag || null, teamId: cupResults.champion },
      });
      const champRoster = await tx.user.findMany({ where: { teamId: cupResults.champion, status: "ACTIVE", isBot: false }, select: { id: true } });
      for (const p of champRoster) await tx.trophyPlayer.create({ data: { trophyId: trophy.id, userId: p.id } });
      await tx.post.create({
        data: { teamId: cupResults.champion, type: "TROPHY", trophyId: trophy.id, text: `${winnerTeam.name} a câștigat ${league.name}! 🏆` },
      });

      await tx.league.update({
        where: { id: league.id },
        data: { status: "FINISHED", closedAt: new Date(), winnerTeamId: cupResults.champion },
      });

      const teamIds = [cupResults.champion, cupResults.finalist, ...cupResults.semifinalists, ...cupResults.quarterfinalists].filter(Boolean);
      const teams = await tx.team.findMany({ where: { id: { in: teamIds } }, select: { id: true, name: true } });
      const teamNameById = Object.fromEntries(teams.map(t => [t.id, t.name]));

      const standingsRows = [];
      let pos = 1;
      standingsRows.push({ position: pos++, teamId: cupResults.champion, teamName: teamNameById[cupResults.champion] });
      if (cupResults.finalist) standingsRows.push({ position: pos++, teamId: cupResults.finalist, teamName: teamNameById[cupResults.finalist] });
      for (const t of cupResults.semifinalists) standingsRows.push({ position: pos++, teamId: t, teamName: teamNameById[t] });
      for (const t of cupResults.quarterfinalists) standingsRows.push({ position: pos++, teamId: t, teamName: teamNameById[t] });

      const topScorers = await buildTopScorers(tx, [league.id]);
      await archiveCompetition(tx, {
        seasonNumber, league, championTeamId: cupResults.champion, championTeamName: teamNameById[cupResults.champion],
        standingsRows, topScorers,
      });
    });
  } catch (err) {
    if (err.code === "P2002") return;
    throw err;
  }
}

/**
 * Season-close prizes for the top 3 of a league's player influence board:
 * a pending SeasonInfluenceReward (collected from the feed) plus an
 * MVP_LIGA Trophy (tier = rank) in the player's trophy case. Runs inside
 * closeGlobalSeason's transaction.
 */
const PLAYER_INFLUENCE_PRIZES = [
  { rank: 1, cash: 50000, tokens: 50 },
  { rank: 2, cash: 25000, tokens: 25 },
  { rank: 3, cash: 10000, tokens: 10 },
];
const TEAM_INFLUENCE_PRIZES = [
  { rank: 1, cash: 500000 },
  { rank: 2, cash: 250000 },
  { rank: 3, cash: 100000 },
];

async function awardLeagueInfluencePrizes(tx, league) {
  const board = await leaguePlayerInfluenceBoard(league.id, 3, tx);
  const seasonNumber = league.seasonNumber || 0;

  for (const row of board) {
    if (!row.user) continue;
    const base = PLAYER_INFLUENCE_PRIZES.find(p => p.rank === row.rank);
    if (!base) continue;
    const scale = prizeScale(league);
    const prize = { cash: Math.round(base.cash * scale), tokens: Math.round(base.tokens * scale) };

    await tx.seasonInfluenceReward.upsert({
      where: { userId_seasonNumber_leagueId: { userId: row.user.id, seasonNumber, leagueId: league.id } },
      update: {},
      create: {
        userId: row.user.id, seasonNumber, leagueId: league.id, leagueName: league.name,
        rank: row.rank, influence: row.influence, cash: prize.cash, tokens: prize.tokens,
      },
    });

    if (row.team?.id) {
      const trophy = await tx.trophy.create({
        data: {
          seasonNumber, competitionType: "MVP_LIGA", tier: row.rank,
          competitionName: `MVP Influență — ${league.name}`, countryCode: league.flag || null, teamId: row.team.id,
        },
      });
      await tx.trophyPlayer.create({ data: { trophyId: trophy.id, userId: row.user.id } });
    }
  }
}

/**
 * Season-close Golden Boot (Gheata de Aur): a GHETA_AUR trophy for the
 * player who scored the most goals across every competition this season,
 * among the clubs of this LIGA. Trophy only — no cash/token prize, no feed
 * post (mirrors the MVP_LIGA distinction). Runs inside closeGlobalSeason's
 * transaction, per LIGA.
 */
async function awardLeagueTopScorerTrophy(tx, league) {
  const { scorers } = await leagueSeasonTopScorers(league.id, 1, tx);
  const top = scorers[0];
  if (!top || !top.goals || !top.user || !top.team) return;

  const seasonNumber = league.seasonNumber || 0;
  const trophy = await tx.trophy.create({
    data: {
      seasonNumber, competitionType: "GHETA_AUR", tier: null,
      competitionName: `Gheata de Aur — ${league.name}`, countryCode: league.flag || null, teamId: top.team.id,
    },
  });
  await tx.trophyPlayer.create({ data: { trophyId: trophy.id, userId: top.user.id } });
}

/**
 * Season-day indexes (0 = `startDate`) that already host a non-league cup
 * match — Cupa Națională or a continental cup — in the given season.
 */
async function cupMatchDayIndexes(tx, seasonId, startDate) {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const rows = await tx.match.findMany({
    where: { league: { seasonId, type: { in: ["CUPA_INTERNA", "CUPA_CAMPIONILOR", "CUPA_INTERNATIONALA"] } } },
    select: { scheduledAt: true },
  });
  const start = new Date(startDate).getTime();
  return new Set(rows.map(r => Math.floor((new Date(r.scheduledAt).getTime() - start) / DAY_MS)));
}

/** Season-close budget prizes for the global top-3 team influence board. */
async function awardGlobalTeamInfluencePrizes(tx, season) {
  const board = await seasonTeamInfluenceBoard(season.id, 3, tx);
  for (const row of board) {
    const prize = TEAM_INFLUENCE_PRIZES.find(p => p.rank === row.rank);
    if (!prize || !row.team) continue;
    await tx.team.update({ where: { id: row.team.id }, data: { budget: { increment: prize.cash } } });
  }
}

module.exports = {
  computeStandings, computeCupResults, getOrCreateCurrentSeason, findCurrentSeason, CURRENT_SEASON_STATUSES,
  globalSeasonReadiness, closeSeason, startNewSeason, nationalCupForLeague,
  leaguePlayerCash, prizeScale, listSeasons, getSeasonArchive, awardCupTrophyAtFinal, CUP_TYPES, buildKnockoutLeague,
  leaguePlayerInfluenceBoard, seasonTeamInfluenceBoard, seasonTeamInfluenceRank,
  leagueSeasonTopScorers, awardLeagueTopScorerTrophy,
  PLAYER_INFLUENCE_PRIZES, TEAM_INFLUENCE_PRIZES,
};
