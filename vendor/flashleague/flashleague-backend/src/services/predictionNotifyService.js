// "Collect your winnings" notifications for Predicții.
//
// A WON prediction pays out only when the player taps Collect
// (Prediction.collectedAt), and so do the group token rewards
// (PredictionReward.collectedAt). Predictions are settled when a match's live
// replay ends (liveMatchService.finalizeLiveMatch), so telling the player then
// never spoils a result.
//
// Run by the worker every few minutes (flashcup-workers predictionRemindersJob):
//   1. new  — a player has wins/tokens not yet announced → one notification
//             with everything they have left to collect;
//   2. remind — still uncollected 24h after that → one last reminder (that
//               lands on the last day the win is still on the board).
// At most one such notification per player per hour (THROTTLE_MS): wins that
// land inside that window are announced with the next one. Each row is
// announced at most once and reminded at most once.
const prisma = require("../config/db");
const logger = require("../config/logger");
const { sendToUsers } = require("./pushService");
const { truncateToDay } = require("../utils/predictions");

const TAG = "pred-collect"; // also the push tag: a newer one replaces the older on the device
const THROTTLE_MS = 60 * 60 * 1000;
const REMIND_AFTER_MS = 24 * 60 * 60 * 1000;
const MAX_USERS_PER_RUN = 300;

const fmtCash = (n) => Math.round(n).toLocaleString("ro-RO");
const DAY_MS = 24 * 60 * 60 * 1000;

// The Predicții board only lists yesterday / today / tomorrow, so a win can be
// collected only while its match day is yesterday or later. Older ones are out
// of reach: never announce them and never count them in the badge.
function collectableSince(now) {
  return new Date(truncateToDay(now).getTime() - DAY_MS);
}
const collectablePredictions = (now) => ({ outcome: "WON", collectedAt: null, match: { scheduledAt: { gte: collectableSince(now) } } });
const collectableRewards = (now) => ({ collectedAt: null, day: { gte: collectableSince(now) } });

/** Users with at least one row matching the phase's "due" condition. */
async function dueUsers(phase, now) {
  const predWhere = collectablePredictions(now);
  const rewWhere = collectableRewards(now);
  if (phase === "new") {
    predWhere.collectNotifiedAt = null;
    rewWhere.collectNotifiedAt = null;
  } else {
    const before = new Date(now.getTime() - REMIND_AFTER_MS);
    Object.assign(predWhere, { collectNotifiedAt: { lte: before }, collectRemindedAt: null });
    Object.assign(rewWhere, { collectNotifiedAt: { lte: before }, collectRemindedAt: null });
  }
  const [p, r] = await Promise.all([
    prisma.prediction.findMany({ where: predWhere, select: { userId: true }, distinct: ["userId"], take: MAX_USERS_PER_RUN }),
    prisma.predictionReward.findMany({ where: rewWhere, select: { userId: true }, distinct: ["userId"], take: MAX_USERS_PER_RUN }),
  ]);
  return { userIds: [...new Set([...p, ...r].map((x) => x.userId))].slice(0, MAX_USERS_PER_RUN), predWhere, rewWhere };
}

/** Everything each user still has to collect: { wins, cash, tokens }. */
async function uncollectedTotals(userIds, now = new Date()) {
  const [preds, rewards] = await Promise.all([
    prisma.prediction.groupBy({
      by: ["userId"],
      where: { ...collectablePredictions(now), userId: { in: userIds } },
      _count: { _all: true },
      _sum: { payout: true },
    }),
    prisma.predictionReward.groupBy({
      by: ["userId"],
      where: { ...collectableRewards(now), userId: { in: userIds } },
      _count: { _all: true },
    }),
  ]);
  const out = new Map(userIds.map((id) => [id, { wins: 0, cash: 0, tokens: 0 }]));
  for (const p of preds) Object.assign(out.get(p.userId), { wins: p._count._all, cash: p._sum.payout || 0 });
  for (const r of rewards) out.get(r.userId).tokens = r._count._all;
  return out;
}

function message(phase, { wins, cash, tokens }) {
  const parts = [];
  if (cash > 0) parts.push(`${fmtCash(cash)} bani`);
  if (tokens > 0) parts.push(`${tokens} ${tokens === 1 ? "token" : "tokeni"}`);
  const what = parts.join(" și ");
  const from = wins > 0 ? ` din ${wins} ${wins === 1 ? "pronostic câștigător" : "pronosticuri câștigătoare"}` : " din pronosticuri";
  return phase === "new"
    ? { title: "Ai câștiguri de colectat 💰", body: `Te așteaptă ${what}${from}. Intră la Predicții și colectează-le!` }
    : { title: "Nu uita de câștiguri! ⏰", body: `Încă n-ai colectat ${what}${from}. Nu le lăsa să expire — colectează-le la Predicții.` };
}

async function runPhase(phase, now) {
  const { userIds, predWhere, rewWhere } = await dueUsers(phase, now);
  if (!userIds.length) return 0;

  // Throttle: skip players who got one of these in the last hour; their rows
  // stay due and are picked up on a later run.
  const recent = await prisma.notification.findMany({
    where: { userId: { in: userIds }, tag: TAG, createdAt: { gte: new Date(now.getTime() - THROTTLE_MS) } },
    select: { userId: true },
    distinct: ["userId"],
  });
  const skip = new Set(recent.map((r) => r.userId));
  const targets = userIds.filter((id) => !skip.has(id));
  if (!targets.length) return 0;

  // Claim the rows first (guarded by the same "due" condition), so an
  // overlapping run can never announce them twice.
  const stamp = phase === "new" ? { collectNotifiedAt: now } : { collectRemindedAt: now };
  await prisma.$transaction([
    prisma.prediction.updateMany({ where: { ...predWhere, userId: { in: targets } }, data: stamp }),
    prisma.predictionReward.updateMany({ where: { ...rewWhere, userId: { in: targets } }, data: stamp }),
  ]);

  const totals = await uncollectedTotals(targets, now);
  let sent = 0;
  for (const userId of targets) {
    const t = totals.get(userId);
    if (!t || (t.cash <= 0 && t.tokens <= 0)) continue; // collected in the meantime
    await sendToUsers([userId], { ...message(phase, t), url: "/predictions", tag: TAG }, { ttl: 12 * 60 * 60 });
    sent++;
  }
  return sent;
}

/** One pass of both phases. Returns { announced, reminded }. */
async function notifyUncollectedPredictions(now = new Date()) {
  const announced = await runPhase("new", now);
  const reminded = await runPhase("remind", now);
  if (announced || reminded) logger.info({ announced, reminded }, "[predicții] Notificări de colectare trimise");
  return { announced, reminded };
}

/** Badge data for one player: { count, cash, tokens } still collectable. */
async function uncollectedSummary(userId, now = new Date()) {
  const t = (await uncollectedTotals([userId], now)).get(userId);
  return { count: t.wins + t.tokens, cash: t.cash, tokens: t.tokens };
}

module.exports = { notifyUncollectedPredictions, uncollectedSummary, TAG };
