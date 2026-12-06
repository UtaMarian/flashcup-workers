const prisma = require("../config/db");
const { betAmountForLevel, truncateToDay, lockedOdds } = require("../utils/predictions");
const { bettingContext, isLeagueVisible, canBetOnLeague } = require("../services/predictionVisibility");
const { bumpMissions } = require("../services/missionsService");
const { trackFeature, trackEconomy } = require("../services/analyticsService");
const { getGameSettings } = require("../services/settingsService");

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_OFFSET = { yesterday: -1, today: 0, tomorrow: 1 };
const BOARD_TYPE_ORDER = [
  "LIGA", "CUPA_INTERNA", "CUPA_CAMPIONILOR", "CUPA_INTERNATIONALA",
  "SUPERCUPA_NATIONALA", "SUPERCUPA_INTERNATIONALA",
];

// Resolves ?day=yesterday|today|tomorrow to a [start, end) local-day window.
// Returns null for an invalid value.
function dayWindow(dayParam) {
  const offset = DAY_OFFSET[dayParam];
  if (offset === undefined) return null;
  const start = new Date(truncateToDay(new Date()).getTime() + offset * DAY_MS);
  return { start, end: new Date(start.getTime() + DAY_MS) };
}

// GET /api/predictions/board?day=yesterday|today|tomorrow
// Lightweight index of the day's competitions — the leagues/cups with at
// least one match scheduled that day that the caller may bet on (their team's
// championship + national cup, the continental cups and the supercups — see
// services/predictionVisibility.js; plus any competition where they already
// hold a bet that day), with the caller's WON/total progress
// and token-reward state per competition. Deliberately carries NO match or
// team detail: the client hydrates each competition's rows separately via
// GET /board/:leagueId, so the page paints fast and the DB is hit with one
// small query per competition instead of a single heavy join.
async function getBoard(req, res, next) {
  try {
    const dayParam = req.query.day || "today";
    const win = dayWindow(dayParam);
    if (!win) return res.status(400).json({ error: "Parametru 'day' invalid — acceptate: yesterday, today, tomorrow." });

    const user = req.user;

    const [allMatches, ctx, settings] = await Promise.all([
      prisma.match.findMany({
        where: { scheduledAt: { gte: win.start, lt: win.end } },
        select: {
          id: true,
          leagueId: true,
          league: { select: { id: true, name: true, type: true, flag: true, parentLeagueId: true, countryCode: true } },
        },
        orderBy: [{ leagueId: "asc" }, { scheduledAt: "asc" }],
      }),
      bettingContext(user),
      getGameSettings(),
    ]);

    if (!allMatches.length) {
      return res.json({ day: dayParam, stake: betAmountForLevel(user.level, settings), groups: [] });
    }

    const myPredictions = await prisma.prediction.findMany({
      where: { userId: user.id, matchId: { in: allMatches.map(m => m.id) } },
      select: { matchId: true, outcome: true },
    });
    const predictedMatchIds = new Set(myPredictions.map(p => p.matchId));

    // Keep a competition if the caller may bet on it, or if they already hold
    // a bet in it (placed before this filter existed — so it can be collected).
    const keepLeague = new Set();
    for (const m of allMatches) {
      if (isLeagueVisible(m.league, ctx) || predictedMatchIds.has(m.id)) keepLeague.add(m.leagueId);
    }
    const matches = allMatches.filter(m => keepLeague.has(m.leagueId));
    const leagueIds = [...keepLeague];

    const rewards = await prisma.predictionReward.findMany({
      where: { userId: user.id, leagueId: { in: leagueIds }, day: win.start },
      select: { id: true, milestone: true, collectedAt: true, leagueId: true },
    });
    const outcomeByMatch = Object.fromEntries(myPredictions.map(p => [p.matchId, p.outcome]));
    const rewardsByLeague = {};
    for (const r of rewards) (rewardsByLeague[r.leagueId] ||= []).push(r);

    const byLeague = {};
    for (const m of matches) {
      const g = (byLeague[m.leagueId] ||= { league: m.league, total: 0, won: 0 });
      g.total++;
      if (outcomeByMatch[m.id] === "WON") g.won++;
    }

    // Own championship first, then national cup, continental cups, supercups.
    const typeRank = (type) => {
      const i = BOARD_TYPE_ORDER.indexOf(type);
      return i === -1 ? BOARD_TYPE_ORDER.length : i;
    };
    const ownFirst = (g) => (g.league.id === ctx.teamLeagueId ? 0 : 1);
    const ordered = Object.values(byLeague).sort((a, b) =>
      ownFirst(a) - ownFirst(b) || typeRank(a.league.type) - typeRank(b.league.type));

    const groups = ordered.map(g => ({
      league: { id: g.league.id, name: g.league.name, type: g.league.type, flag: g.league.flag || null },
      progress: { won: g.won, total: g.total },
      rewards: (rewardsByLeague[g.league.id] || [])
        .sort((a, b) => a.milestone - b.milestone)
        .map(r => ({ id: r.id, milestone: r.milestone, collected: !!r.collectedAt })),
    }));

    res.json({ day: dayParam, stake: betAmountForLevel(user.level, settings), groups });
  } catch (err) {
    next(err);
  }
}

// GET /api/predictions/board/:leagueId?day=yesterday|today|tomorrow
// The rows for ONE competition on the given day — team crests, squad-level
// totals, crowd influence and the caller's own prediction per match. Called
// once per competition by the client, right after GET /board.
async function getBoardGroup(req, res, next) {
  try {
    const dayParam = req.query.day || "today";
    const win = dayWindow(dayParam);
    if (!win) return res.status(400).json({ error: "Parametru 'day' invalid — acceptate: yesterday, today, tomorrow." });

    const user = req.user;
    const { leagueId } = req.params;

    const matches = await prisma.match.findMany({
      where: { leagueId, scheduledAt: { gte: win.start, lt: win.end } },
      include: {
        homeTeam: { include: { players: { select: { level: true, status: true } } } },
        awayTeam: { include: { players: { select: { level: true, status: true } } } },
      },
      orderBy: { scheduledAt: "asc" },
    });

    const myPredictions = matches.length
      ? await prisma.prediction.findMany({ where: { userId: user.id, matchId: { in: matches.map(m => m.id) } } })
      : [];
    const predictionByMatch = Object.fromEntries(myPredictions.map(p => [p.matchId, p]));

    const sumActiveLevels = (team) =>
      (team?.players || []).filter(p => p.status === "ACTIVE").reduce((s, p) => s + p.level, 0);
    const stripTeam = (team) => {
      if (!team) return null;
      const { players, ...rest } = team;
      return rest;
    };

    const now = new Date();
    const isLocked = (m) => m.status !== "SCHEDULED" || !m.homeTeamId || !m.awayTeamId || new Date(m.scheduledAt) <= now;

    const rows = matches.map(m => {
      const mine = predictionByMatch[m.id];
      const played = m.status === "PLAYED";
      return {
        id: m.id,
        round: m.round,
        scheduledAt: m.scheduledAt,
        status: m.status,
        homeTeam: stripTeam(m.homeTeam),
        awayTeam: stripTeam(m.awayTeam),
        homeGoals: m.homeGoals,
        awayGoals: m.awayGoals,
        homeInfluence: m.homeInfluence,
        awayInfluence: m.awayInfluence,
        homeTotalLevel: played ? (m.homeTotalLevel ?? 0) : sumActiveLevels(m.homeTeam),
        awayTotalLevel: played ? (m.awayTotalLevel ?? 0) : sumActiveLevels(m.awayTeam),
        myPrediction: mine ? {
          id: mine.id, choice: mine.choice, stake: mine.stake, outcome: mine.outcome,
          payout: mine.payout, collected: !!mine.collectedAt,
          odds: mine.odds ?? null,
          superMultiplier: mine.superMultiplier || null,
        } : null,
        locked: isLocked(m),
      };
    });

    res.json({ leagueId, matches: rows });
  } catch (err) {
    next(err);
  }
}

// POST /api/predictions   { matchId, choice }
// choice is "1" (home win), "X" (draw) or "2" (away win). First pick on a
// match costs a flat cash stake determined by the user's level
// (betAmountForLevel) — same stake-deduction shape as addChoreography
// (matches.controller.js). The user can freely change `choice` afterwards,
// with no re-charge, as long as the match hasn't kicked off yet.
async function placePrediction(req, res, next) {
  try {
    const user = req.user;
    const { matchId, choice } = req.body;
    if (!["1", "X", "2"].includes(choice)) {
      return res.status(400).json({ error: "Predicție invalidă — acceptate: 1, X, 2." });
    }

    const match = await prisma.match.findUnique({ where: { id: matchId } });
    if (!match) return res.status(404).json({ error: "Meciul nu există." });
    if (match.status !== "SCHEDULED" || !match.homeTeamId || !match.awayTeamId) {
      return res.status(409).json({ error: "Nu mai poți paria pe acest meci." });
    }
    if (new Date(match.scheduledAt) <= new Date()) {
      return res.status(409).json({ error: "Meciul a început deja." });
    }

    const existing = await prisma.prediction.findUnique({
      where: { userId_matchId: { userId: user.id, matchId } },
    });

    // Changing a pick you already hold is always allowed; a new bet only on
    // the competitions the board shows you.
    if (!existing && !(await canBetOnLeague(user, match.leagueId))) {
      return res.status(403).json({ error: "Poți paria doar pe competițiile echipei tale (campionat, cupă și supercupă națională) și pe competițiile internaționale." });
    }

    // Fixed price for every pick (x2); a SUPERBET keeps its own total (x10).
    const odds = lockedOdds(existing?.superMultiplier);

    if (existing) {
      const prediction = await prisma.prediction.update({ where: { id: existing.id }, data: { choice, odds } });
      return res.json({ prediction, cashRemaining: user.cash });
    }

    const stake = betAmountForLevel(user.level, await getGameSettings());
    if (user.cash < stake) {
      return res.status(409).json({ error: `Nu ai suficienți bani. Cost: ${stake}, disponibil: ${user.cash}.` });
    }

    let prediction;
    try {
      prediction = await prisma.$transaction(async (tx) => {
        const r = await tx.user.updateMany({ where: { id: user.id, cash: { gte: stake } }, data: { cash: { decrement: stake } } });
        if (r.count === 0) throw Object.assign(new Error(`Nu ai suficienți bani. Cost: ${stake}.`), { status: 409 });
        return tx.prediction.create({ data: { userId: user.id, matchId, choice, stake, odds } });
      });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      // Concurrent duplicate bet on the same match — the unique (userId, matchId) wins.
      if (err.code === "P2002") return res.status(409).json({ error: "Ai pariat deja pe acest meci." });
      throw err;
    }

    trackFeature("PREDICT");
    trackEconomy("PREDICTION_STAKE", { cash: -stake });
    await bumpMissions(user.id, "PREDICT");

    res.status(201).json({ prediction, cashRemaining: user.cash - stake });
  } catch (err) {
    next(err);
  }
}

// POST /api/predictions/:id/collect
// Claims the cash payout for one of the caller's own WON, uncollected predictions.
async function collectPrediction(req, res, next) {
  try {
    const user = req.user;
    const prediction = await prisma.prediction.findUnique({ where: { id: req.params.id } });
    if (!prediction || prediction.userId !== user.id) return res.status(404).json({ error: "Predicția nu există." });
    if (prediction.outcome !== "WON") return res.status(409).json({ error: "Această predicție nu este câștigătoare." });
    if (prediction.collectedAt) return res.status(409).json({ error: "Câștigul a fost deja colectat." });

    // Guarded on collectedAt so a double tap can't collect the payout twice.
    const updated = await prisma.$transaction(async (tx) => {
      const marked = await tx.prediction.updateMany({ where: { id: prediction.id, collectedAt: null }, data: { collectedAt: new Date() } });
      if (marked.count !== 1) throw Object.assign(new Error("Câștigul a fost deja colectat."), { status: 409 });
      await tx.user.update({ where: { id: user.id }, data: { cash: { increment: prediction.payout } } });
      return tx.prediction.findUnique({ where: { id: prediction.id } });
    });
    trackEconomy("PREDICTION_PAYOUT", { cash: prediction.payout });

    res.json({ prediction: updated, cashRemaining: user.cash + prediction.payout });
  } catch (err) {
    next(err);
  }
}

// DELETE /api/predictions/:id
// Cancels one of the caller's own still-pending predictions (match not yet
// kicked off) and refunds the flat cash stake. Clicking an already-selected
// 1 / X / 2 chip in the UI unchecks the bet through here.
async function cancelPrediction(req, res, next) {
  try {
    const user = req.user;
    const prediction = await prisma.prediction.findUnique({ where: { id: req.params.id } });
    if (!prediction || prediction.userId !== user.id) return res.status(404).json({ error: "Predicția nu există." });
    if (prediction.outcome !== "PENDING" || prediction.collectedAt) {
      return res.status(409).json({ error: "Predicția a fost deja decontată." });
    }

    const match = await prisma.match.findUnique({ where: { id: prediction.matchId } });
    if (match && (match.status !== "SCHEDULED" || new Date(match.scheduledAt) <= new Date())) {
      return res.status(409).json({ error: "Meciul a început deja — pariul nu mai poate fi retras." });
    }

    await prisma.$transaction([
      prisma.user.update({ where: { id: user.id }, data: { cash: { increment: prediction.stake } } }),
      prisma.prediction.delete({ where: { id: prediction.id } }),
    ]);

    trackEconomy("PREDICTION_REFUND", { cash: prediction.stake });
    res.json({ success: true, refunded: prediction.stake, cashRemaining: user.cash + prediction.stake });
  } catch (err) {
    next(err);
  }
}

// POST /api/predictions/rewards/:id/collect
// Claims the +1 token for one of the caller's own eligible, uncollected group rewards.
async function collectReward(req, res, next) {
  try {
    const user = req.user;
    const reward = await prisma.predictionReward.findUnique({ where: { id: req.params.id } });
    if (!reward || reward.userId !== user.id) return res.status(404).json({ error: "Recompensa nu există." });
    if (reward.collectedAt) return res.status(409).json({ error: "Tokenul a fost deja colectat." });

    const updated = await prisma.$transaction(async (tx) => {
      const marked = await tx.predictionReward.updateMany({ where: { id: reward.id, collectedAt: null }, data: { collectedAt: new Date() } });
      if (marked.count !== 1) throw Object.assign(new Error("Tokenul a fost deja colectat."), { status: 409 });
      await tx.user.update({ where: { id: user.id }, data: { tokens: { increment: 1 } } });
      return tx.predictionReward.findUnique({ where: { id: reward.id } });
    });
    trackEconomy("PREDICTION_MILESTONE", { tokens: 1 });

    res.json({ reward: updated, tokensRemaining: user.tokens + 1 });
  } catch (err) {
    next(err);
  }
}

/* ---------------------------------------------------------------- backlog
   Winnings the board no longer lists: the tabs show yesterday / today /
   tomorrow only, so a WON pick or a token reward from before yesterday would
   otherwise sit uncollected forever. The Ieri tab shows them in a section of
   their own, each collectable on its own or all at once. */

const BACKLOG_LIMIT = 100;
const backlogCutoff = () => dayWindow("yesterday").start;
const backlogPredictionsWhere = (userId) => ({
  userId, outcome: "WON", collectedAt: null, match: { scheduledAt: { lt: backlogCutoff() } },
});
const backlogRewardsWhere = (userId) => ({ userId, collectedAt: null, day: { lt: backlogCutoff() } });
const LEAGUE_BRIEF = { select: { id: true, name: true, type: true, flag: true } };
const TEAM_BRIEF = { select: { id: true, name: true, colorHex: true, colorHex2: true, logoUrl: true } };

// GET /api/predictions/backlog
// → { predictions: [...], rewards: [...], totals: { cash, tokens, count }, hasMore }
async function getBacklog(req, res, next) {
  try {
    const userId = req.user.id;
    const [predictions, rewards, cashAgg, predCount] = await Promise.all([
      prisma.prediction.findMany({
        where: backlogPredictionsWhere(userId),
        select: {
          id: true, choice: true, stake: true, payout: true, superMultiplier: true,
          match: {
            select: {
              id: true, scheduledAt: true, homeGoals: true, awayGoals: true, penaltyScore: true,
              league: LEAGUE_BRIEF, homeTeam: TEAM_BRIEF, awayTeam: TEAM_BRIEF,
            },
          },
        },
        orderBy: { match: { scheduledAt: "desc" } },
        take: BACKLOG_LIMIT,
      }),
      prisma.predictionReward.findMany({
        where: backlogRewardsWhere(userId),
        select: { id: true, milestone: true, day: true, league: LEAGUE_BRIEF },
        orderBy: { day: "desc" },
        take: BACKLOG_LIMIT,
      }),
      prisma.prediction.aggregate({ where: backlogPredictionsWhere(userId), _sum: { payout: true } }),
      prisma.prediction.count({ where: backlogPredictionsWhere(userId) }),
    ]);
    const tokens = await prisma.predictionReward.count({ where: backlogRewardsWhere(userId) });

    res.json({
      predictions,
      rewards,
      totals: { cash: cashAgg._sum.payout || 0, tokens, count: predCount + tokens },
      hasMore: predCount > predictions.length || tokens > rewards.length,
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/predictions/backlog/collect
// Collects every backlog winning at once → { cash, tokens, cashRemaining, tokensRemaining }.
// Each row is claimed with a guarded update (collectedAt: null), and only the
// rows this request actually claimed are paid — a double tap pays once.
async function collectBacklog(req, res, next) {
  try {
    const userId = req.user.id;
    const stamp = new Date();
    const out = await prisma.$transaction(async (tx) => {
      const preds = await tx.prediction.findMany({ where: backlogPredictionsWhere(userId), select: { id: true } });
      const rews = await tx.predictionReward.findMany({ where: backlogRewardsWhere(userId), select: { id: true } });
      const predIds = preds.map((p) => p.id);
      const rewIds = rews.map((r) => r.id);

      if (predIds.length) {
        await tx.prediction.updateMany({ where: { id: { in: predIds }, collectedAt: null }, data: { collectedAt: stamp } });
      }
      if (rewIds.length) {
        await tx.predictionReward.updateMany({ where: { id: { in: rewIds }, collectedAt: null }, data: { collectedAt: stamp } });
      }
      const [cashAgg, tokens] = await Promise.all([
        predIds.length
          ? tx.prediction.aggregate({ where: { id: { in: predIds }, collectedAt: stamp }, _sum: { payout: true } })
          : { _sum: { payout: 0 } },
        rewIds.length ? tx.predictionReward.count({ where: { id: { in: rewIds }, collectedAt: stamp } }) : 0,
      ]);
      const cash = cashAgg._sum.payout || 0;
      const user = (cash || tokens)
        ? await tx.user.update({ where: { id: userId }, data: { cash: { increment: cash }, tokens: { increment: tokens } }, select: { cash: true, tokens: true } })
        : await tx.user.findUnique({ where: { id: userId }, select: { cash: true, tokens: true } });
      return { cash, tokens, cashRemaining: user.cash, tokensRemaining: user.tokens };
    });

    if (out.cash) trackEconomy("PREDICTION_PAYOUT", { cash: out.cash });
    if (out.tokens) trackEconomy("PREDICTION_MILESTONE", { tokens: out.tokens });
    res.json(out);
  } catch (err) {
    next(err);
  }
}

module.exports = { getBoard, getBoardGroup, placePrediction, cancelPrediction, collectPrediction, collectReward, getBacklog, collectBacklog };
