const prisma = require("../config/db");

/**
 * A player's career, season by season — what the player page's "Istoric
 * sezoane" shows. One entry per (season, club) the player actually played
 * for: appearances + average / best match rating (MatchPlayerRating), goals
 * and assists (MatchEvent GOAL rows) across every competition of that season,
 * the club's championship that season and, once the season is closed, the
 * club's frozen TeamSeasonRecord (final place, movement, qualification, cup).
 * Trophies are not included — the caller already has the player's trophies
 * (each carries its seasonNumber).
 */
async function playerSeasonHistory(userId) {
  const [ratingRows, goalRows] = await Promise.all([
    prisma.$queryRaw`
      SELECT l."seasonNumber" AS season, r."teamId" AS "teamId",
             COUNT(*)::int AS apps, AVG(r.rating)::float AS avg, MAX(r.rating)::int AS best
      FROM "MatchPlayerRating" r
      JOIN "Match" m ON m.id = r."matchId"
      JOIN "League" l ON l.id = m."leagueId"
      WHERE r."userId" = ${userId} AND l."seasonNumber" IS NOT NULL
      GROUP BY 1, 2`,
    prisma.$queryRaw`
      SELECT l."seasonNumber" AS season, e."teamId" AS "teamId",
             SUM(CASE WHEN e."scorerId" = ${userId} THEN 1 ELSE 0 END)::int AS goals,
             SUM(CASE WHEN e."assistId" = ${userId} THEN 1 ELSE 0 END)::int AS assists
      FROM "MatchEvent" e
      JOIN "Match" m ON m.id = e."matchId"
      JOIN "League" l ON l.id = m."leagueId"
      WHERE e.type = 'GOAL' AND (e."scorerId" = ${userId} OR e."assistId" = ${userId})
        AND l."seasonNumber" IS NOT NULL
      GROUP BY 1, 2`,
  ]);

  const key = (s, t) => `${s}:${t}`;
  const entries = new Map();
  const entry = (season, teamId) => {
    const k = key(season, teamId);
    if (!entries.has(k)) entries.set(k, { seasonNumber: season, teamId, apps: 0, avgRating: null, bestRating: null, goals: 0, assists: 0 });
    return entries.get(k);
  };
  for (const r of ratingRows) {
    const e = entry(r.season, r.teamId);
    e.apps = r.apps;
    e.avgRating = r.avg != null ? Math.round(r.avg) / 10 : null;
    e.bestRating = r.best != null ? r.best / 10 : null;
  }
  for (const r of goalRows) {
    const e = entry(r.season, r.teamId);
    e.goals = r.goals;
    e.assists = r.assists;
  }
  if (!entries.size) return [];

  const list = [...entries.values()];
  const teamIds = [...new Set(list.map(e => e.teamId))];
  const seasons = [...new Set(list.map(e => e.seasonNumber))];

  const [teams, records, ligaRows, current] = await Promise.all([
    prisma.team.findMany({ where: { id: { in: teamIds } }, select: { id: true, name: true, colorHex: true, colorHex2: true, logoUrl: true } }),
    prisma.teamSeasonRecord.findMany({ where: { teamId: { in: teamIds }, seasonNumber: { in: seasons } } }),
    // The championship each club played that season (also for the season in
    // progress, which has no TeamSeasonRecord yet).
    prisma.$queryRaw`
      SELECT DISTINCT l."seasonNumber" AS season, x.team AS "teamId", l.id, l.name, l.flag, l.tier
      FROM "League" l
      JOIN "Match" m ON m."leagueId" = l.id
      CROSS JOIN LATERAL (VALUES (m."homeTeamId"), (m."awayTeamId")) AS x(team)
      WHERE l.type = 'LIGA' AND x.team = ANY(${teamIds}) AND l."seasonNumber" = ANY(${seasons})`,
    prisma.season.findFirst({ where: { status: { in: ["ACTIVE", "OFF_SEASON"] } }, orderBy: { number: "desc" }, select: { number: true, status: true } }),
  ]);
  const teamById = Object.fromEntries(teams.map(t => [t.id, t]));
  const recordBy = Object.fromEntries(records.map(r => [key(r.seasonNumber, r.teamId), r]));
  const ligaBy = Object.fromEntries(ligaRows.map(r => [key(r.season, r.teamId), r]));

  const bySeason = new Map();
  for (const e of list) {
    const rec = recordBy[key(e.seasonNumber, e.teamId)] || null;
    const liga = ligaBy[key(e.seasonNumber, e.teamId)] || null;
    const item = {
      team: teamById[e.teamId] || null,
      league: liga ? { id: liga.id, name: liga.name, flag: liga.flag, tier: liga.tier ?? rec?.tier ?? null }
        : rec ? { id: rec.leagueId, name: rec.leagueName, flag: null, tier: rec.tier } : null,
      apps: e.apps, avgRating: e.avgRating, bestRating: e.bestRating, goals: e.goals, assists: e.assists,
      record: rec ? {
        finalPosition: rec.finalPosition, points: rec.points, movement: rec.movement,
        qualification: rec.qualification, cupResult: rec.cupResult,
      } : null,
    };
    if (!bySeason.has(e.seasonNumber)) bySeason.set(e.seasonNumber, []);
    bySeason.get(e.seasonNumber).push(item);
  }

  return [...bySeason.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([seasonNumber, clubs]) => ({
      seasonNumber,
      inProgress: current?.number === seasonNumber && current.status === "ACTIVE",
      clubs: clubs.sort((a, b) => b.apps - a.apps),
    }));
}

module.exports = { playerSeasonHistory };
