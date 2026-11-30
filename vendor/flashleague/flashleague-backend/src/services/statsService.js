// Admin stats dashboard — engagement, retention, feature usage and economy,
// computed from the daily aggregates written by analyticsService.
const prisma = require("../config/db");

const DAY_MS = 24 * 60 * 60 * 1000;
const isoDay = (d) => new Date(d).toISOString().slice(0, 10);

/** Every UTC day from `from` to today inclusive, as "YYYY-MM-DD". */
function dayRange(days) {
  const today = new Date(`${isoDay(Date.now())}T00:00:00Z`).getTime();
  return Array.from({ length: days }, (_, i) => isoDay(today - (days - 1 - i) * DAY_MS));
}

/**
 * Transfer market + manager authority section of the dashboard.
 * Window = [from, today]; market/authority figures are current snapshots.
 */
async function getTransferStats(from, range) {
  const [dayRows, funnelRows, clubRows, biggest, marketRows, authorityRows, ncRows] = await Promise.all([
    prisma.$queryRaw`SELECT "createdAt"::date::text AS day, COUNT(*)::int AS n, COALESCE(SUM("fee"), 0)::float8 AS volume,
                            COUNT(*) FILTER (WHERE "fromTeamId" IS NULL)::int AS free
                     FROM "Transfer" WHERE "createdAt" >= ${from} GROUP BY 1`,
    prisma.$queryRaw`SELECT "status", "kind", COUNT(*)::int AS n FROM "TransferOffer" WHERE "createdAt" >= ${from} GROUP BY 1, 2`,
    prisma.$queryRaw`
      WITH f AS (
        SELECT "toTeamId" AS team, "fee" AS spent, 0 AS earned, 1 AS ins, 0 AS outs FROM "Transfer" WHERE "createdAt" >= ${from}
        UNION ALL
        SELECT "fromTeamId", 0, "fee", 0, 1 FROM "Transfer" WHERE "createdAt" >= ${from} AND "fromTeamId" IS NOT NULL
      )
      SELECT t."id", t."name", t."colorHex", SUM(f.spent)::float8 AS spent, SUM(f.earned)::float8 AS earned,
             SUM(f.ins)::int AS "in", SUM(f.outs)::int AS "out"
      FROM f JOIN "Team" t ON t."id" = f.team
      GROUP BY t."id" ORDER BY SUM(f.spent) + SUM(f.earned) DESC, SUM(f.ins) + SUM(f.outs) DESC LIMIT 8`,
    prisma.transfer.findMany({
      where: { createdAt: { gte: from }, fee: { gt: 0 } },
      orderBy: { fee: "desc" },
      take: 5,
      select: {
        id: true, fee: true, createdAt: true,
        player: { select: { id: true, firstName: true, lastName: true, position: true } },
        fromTeam: { select: { name: true } },
        toTeam: { select: { name: true } },
      },
    }),
    prisma.$queryRaw`SELECT
        (SELECT COUNT(*)::int FROM "TransferListing" WHERE "status" = 'LISTED') AS listed,
        (SELECT COALESCE(AVG("price"), 0)::float8 FROM "TransferListing" WHERE "status" = 'LISTED') AS "avgAsking",
        (SELECT COUNT(*)::int FROM "TransferShortlist") AS shortlisted,
        (SELECT COUNT(DISTINCT "teamId")::int FROM "TransferShortlist") AS "clubsScouting"`,
    prisma.$queryRaw`
      SELECT CASE WHEN t."managerAuthority" >= 70 THEN 'HIGH'
                  WHEN t."managerAuthority" >= 40 THEN 'STABLE'
                  WHEN t."managerAuthority" >= 20 THEN 'SHAKY'
                  ELSE 'CRISIS' END AS tier,
             COUNT(*)::int AS n, ROUND(AVG(t."managerAuthority"))::int AS avg
      FROM "Team" t
      WHERE EXISTS (SELECT 1 FROM "User" u WHERE u."teamId" = t."id" AND u."role" = 'MANAGER' AND u."isBot" = false)
      GROUP BY 1`,
    prisma.$queryRaw`SELECT "status", COUNT(*)::int AS n FROM "ManagerPoll"
                     WHERE "kind" = 'NO_CONFIDENCE' AND "createdAt" >= ${from} GROUP BY 1`,
  ]);

  const byDay = Object.fromEntries(dayRows.map(r => [r.day, r]));
  const count = dayRows.reduce((s, r) => s + r.n, 0);
  const volume = dayRows.reduce((s, r) => s + r.volume, 0);
  const free = dayRows.reduce((s, r) => s + r.free, 0);
  const paid = count - free;

  const funnel = { PENDING: 0, ACCEPTED: 0, DECLINED: 0, EXPIRED: 0, CANCELLED: 0 };
  const byKind = { FREE_AGENT: 0, PURCHASE: 0 };
  for (const r of funnelRows) {
    funnel[r.status] = (funnel[r.status] || 0) + r.n;
    byKind[r.kind] = (byKind[r.kind] || 0) + r.n;
  }
  const sent = Object.values(funnel).reduce((s, n) => s + n, 0);
  const decided = sent - funnel.PENDING;

  const tiers = { HIGH: 0, STABLE: 0, SHAKY: 0, CRISIS: 0 };
  let managed = 0, authSum = 0;
  for (const r of authorityRows) { tiers[r.tier] = r.n; managed += r.n; authSum += r.avg * r.n; }
  const nc = Object.fromEntries(ncRows.map(r => [r.status, r.n]));

  return {
    count, volume, free, paid,
    avgFee: paid ? Math.round(volume / paid) : 0,
    series: range.map(day => ({ day, count: byDay[day]?.n || 0, volume: byDay[day]?.volume || 0 })),
    offers: {
      sent, byKind, funnel,
      acceptRate: decided ? Math.round((funnel.ACCEPTED / decided) * 1000) / 10 : null,
    },
    clubs: clubRows.map(r => ({ ...r, net: r.earned - r.spent })),
    biggest,
    market: marketRows[0] || {},
    authority: {
      managed,
      avg: managed ? Math.round(authSum / managed) : null,
      tiers,
      noConfidence: { opened: Object.values(nc).reduce((s, n) => s + n, 0), passed: nc.PASSED || 0, survived: nc.FAILED || 0, open: nc.OPEN || 0 },
    },
  };
}

async function getDashboardStats(days = 30) {
  const range = dayRange(days);
  const from = new Date(`${range[0]}T00:00:00Z`);
  const today = range[range.length - 1];

  const [dauRows, signupRows, wauMau, cohortRows, featureRows, economyRows, supply, liveRows, transfers] = await Promise.all([
    prisma.$queryRaw`SELECT "day"::text AS day, COUNT(*)::int AS n FROM "UserActivityDay" WHERE "day" >= ${from}::date GROUP BY "day"`,
    prisma.$queryRaw`SELECT "registeredAt"::date::text AS day, COUNT(*)::int AS n FROM "User"
                     WHERE "isBot" = false AND "registeredAt" >= ${from} GROUP BY 1`,
    prisma.$queryRaw`SELECT
        COUNT(DISTINCT "userId") FILTER (WHERE "day" > CURRENT_DATE - 7)::int  AS wau,
        COUNT(DISTINCT "userId") FILTER (WHERE "day" > CURRENT_DATE - 30)::int AS mau
      FROM "UserActivityDay" WHERE "day" > CURRENT_DATE - 30`,
    // Cohort = real users who signed up that day; D1/D7 = share active exactly 1 / 7 days later.
    prisma.$queryRaw`
      WITH c AS (SELECT "id", "registeredAt"::date AS d FROM "User" WHERE "isBot" = false AND "registeredAt" >= ${from})
      SELECT c.d::text AS day, COUNT(*)::int AS size,
        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "UserActivityDay" a WHERE a."userId" = c."id" AND a."day" = c.d + 1))::int AS d1,
        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "UserActivityDay" a WHERE a."userId" = c."id" AND a."day" = c.d + 7))::int AS d7
      FROM c GROUP BY c.d`,
    prisma.$queryRaw`SELECT "day"::text AS day, "feature", "count"::int AS n FROM "FeatureUsageDay" WHERE "day" >= ${from}::date`,
    prisma.$queryRaw`SELECT "day"::text AS day, "currency", "reason", "amount"::float8 AS amount, "events"::int AS events
                     FROM "EconomyDay" WHERE "day" >= ${from}::date`,
    prisma.$queryRaw`SELECT COALESCE(SUM("cash"), 0)::float8 AS cash, COALESCE(SUM("tokens"), 0)::float8 AS tokens, COUNT(*)::int AS players
                     FROM "User" WHERE "isBot" = false AND "status" = 'ACTIVE'`,
    prisma.$queryRaw`SELECT
        (SELECT COUNT(*)::int FROM "Match" WHERE "status" = 'LIVE') AS "liveNow",
        (SELECT COUNT(*)::int FROM "MatchChant" WHERE "createdAt" >= ${from}) AS chants,
        (SELECT COUNT(*)::int FROM "MatchChatMessage" WHERE "createdAt" >= ${from}) AS "chatMessages",
        (SELECT COUNT(DISTINCT "matchId")::int FROM "MatchChant" WHERE "createdAt" >= ${from}) AS "matchesWithChants"`,
    getTransferStats(from, range),
  ]);

  const byDay = (rows) => Object.fromEntries(rows.map(r => [r.day, r.n]));
  const dau = byDay(dauRows);
  const signups = byDay(signupRows);

  // Retention — a cohort's D1/D7 only counts once that later day has fully passed.
  const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / DAY_MS);
  const cohorts = cohortRows
    .map(r => ({
      day: r.day,
      size: r.size,
      d1: daysBetween(r.day, today) >= 2 ? r.d1 : null,
      d7: daysBetween(r.day, today) >= 8 ? r.d7 : null,
    }))
    .sort((a, b) => a.day.localeCompare(b.day));
  const weighted = (k) => {
    const done = cohorts.filter(c => c[k] !== null && c.size > 0);
    const size = done.reduce((s, c) => s + c.size, 0);
    return size ? Math.round((done.reduce((s, c) => s + c[k], 0) / size) * 1000) / 10 : null;
  };

  // Feature usage — totals + per-day series.
  const features = {};
  for (const r of featureRows) {
    const f = (features[r.feature] ||= { feature: r.feature, total: 0, byDay: {} });
    f.total += r.n;
    f.byDay[r.day] = r.n;
  }

  // Economy — per-day inflow/outflow per currency and totals per reason.
  const economy = { CASH: { inflow: 0, outflow: 0, byDay: {}, reasons: {} }, TOKENS: { inflow: 0, outflow: 0, byDay: {}, reasons: {} } };
  for (const r of economyRows) {
    const cur = economy[r.currency];
    if (!cur) continue;
    const d = (cur.byDay[r.day] ||= { inflow: 0, outflow: 0 });
    if (r.amount >= 0) { d.inflow += r.amount; cur.inflow += r.amount; } else { d.outflow += -r.amount; cur.outflow += -r.amount; }
    const reason = (cur.reasons[r.reason] ||= { reason: r.reason, amount: 0, events: 0 });
    reason.amount += r.amount;
    reason.events += r.events;
  }
  const shapeCurrency = (c) => ({
    inflow: c.inflow,
    outflow: c.outflow,
    net: c.inflow - c.outflow,
    series: range.map(day => ({ day, inflow: c.byDay[day]?.inflow || 0, outflow: c.byDay[day]?.outflow || 0 })),
    reasons: Object.values(c.reasons).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)),
  });

  return {
    range: { from: range[0], to: today, days },
    engagement: {
      dauToday: dau[today] || 0,
      wau: wauMau[0]?.wau || 0,
      mau: wauMau[0]?.mau || 0,
      players: supply[0]?.players || 0,
      series: range.map(day => ({ day, dau: dau[day] || 0, signups: signups[day] || 0 })),
    },
    retention: { d1: weighted("d1"), d7: weighted("d7"), cohorts },
    features: Object.values(features)
      .sort((a, b) => b.total - a.total)
      .map(f => ({ feature: f.feature, total: f.total, series: range.map(day => f.byDay[day] || 0) })),
    economy: {
      cash: shapeCurrency(economy.CASH),
      tokens: shapeCurrency(economy.TOKENS),
      supply: { cash: supply[0]?.cash || 0, tokens: supply[0]?.tokens || 0 },
    },
    live: liveRows[0] || {},
    transfers,
  };
}

module.exports = { getDashboardStats };
