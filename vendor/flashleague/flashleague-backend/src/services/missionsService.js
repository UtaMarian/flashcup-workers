const prisma = require("../config/db");
const { trackFeature, trackEconomy } = require("./analyticsService");

/* ---------------------------------------------------------
   MISSIONS — small daily and weekly goals with a claimable
   reward. Progress is event-driven: gameplay code calls
   bumpMissions(userId, EVENT) and every mission listening to
   that event moves forward for its current period.

   A period is a string key — "D:2026-11-15" for a day,
   "W:2026-11-09" for the week starting that Monday — so a new
   day/week simply starts a fresh MissionProgress row; nothing
   has to be reset by a job.
--------------------------------------------------------- */

const MISSIONS = [
  { key: "D_TRAIN", period: "daily", event: "TRAIN", target: 5, reward: (lvl) => ({ cash: 40 + lvl * 6 }) },
  { key: "D_PREDICT", period: "daily", event: "PREDICT", target: 3, reward: (lvl) => ({ cash: 40 + lvl * 6 }) },
  { key: "D_CHOREO", period: "daily", event: "CHOREO", target: 1, reward: (lvl) => ({ cash: 60 + lvl * 8, energy: 15 }) },
  { key: "D_GIFT", period: "daily", event: "GIFT", target: 1, reward: () => ({ energy: 10 }) },
  { key: "W_TRAIN", period: "weekly", event: "TRAIN", target: 30, reward: () => ({ tokens: 2 }) },
  { key: "W_PERFECT", period: "weekly", event: "PERFECT", target: 10, reward: () => ({ tokens: 1, energy: 30 }) },
  { key: "W_PRED_WIN", period: "weekly", event: "PRED_WIN", target: 5, reward: (lvl) => ({ cash: 150 + lvl * 20, tokens: 1 }) },
  { key: "W_MATCH", period: "weekly", event: "MATCH", target: 3, reward: (lvl) => ({ cash: 100 + lvl * 15 }) },
];
const BY_KEY = Object.fromEntries(MISSIONS.map(m => [m.key, m]));

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Period key + the moment it rolls over, for "daily" or "weekly", in server-local time. */
function currentPeriod(kind, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (kind === "daily") {
    const end = new Date(start); end.setDate(end.getDate() + 1);
    return { key: `D:${ymd(start)}`, endsAt: end };
  }
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7)); // back to Monday
  const end = new Date(start); end.setDate(end.getDate() + 7);
  return { key: `W:${ymd(start)}`, endsAt: end };
}

/**
 * Moves every mission listening to `event` forward by `amount` for `userId`.
 * Never throws: missions are a bonus layer, and a hiccup here must not fail
 * the training session / bet / match that triggered it.
 */
async function bumpMissions(userId, event, amount = 1) {
  try {
    for (const mission of MISSIONS) {
      if (mission.event !== event) continue;
      const period = currentPeriod(mission.period).key;
      const row = await prisma.missionProgress.upsert({
        where: { userId_key_period: { userId, key: mission.key, period } },
        update: { progress: { increment: amount } },
        create: { userId, key: mission.key, period, progress: amount },
      });
      // Just completed: Season Pass points (once per mission and period).
      if (row.progress >= mission.target && row.progress - amount < mission.target) {
        // Lazy require — seasonPassService depends on this module.
        await require("./seasonPassService").awardPoints(
          userId, mission.period === "daily" ? "MISSION_DAILY" : "MISSION_WEEKLY", `${mission.key}:${period}`,
        );
      }
    }
  } catch (err) {
    console.error(`Misiuni: nu s-a putut înregistra ${event} pentru ${userId}:`, err.message);
  }
}

/** The caller's missions for the current day and week, with progress and reward. */
async function listMissions(user) {
  const periods = { daily: currentPeriod("daily"), weekly: currentPeriod("weekly") };
  const rows = await prisma.missionProgress.findMany({
    where: { userId: user.id, period: { in: [periods.daily.key, periods.weekly.key] } },
  });
  const byKey = Object.fromEntries(rows.map(r => [r.key, r]));

  const view = (mission) => {
    const row = byKey[mission.key];
    const progress = Math.min(mission.target, row?.progress || 0);
    return {
      key: mission.key,
      target: mission.target,
      progress,
      done: progress >= mission.target,
      claimed: !!row?.claimedAt,
      reward: mission.reward(user.level),
    };
  };

  return {
    daily: { endsAt: periods.daily.endsAt, missions: MISSIONS.filter(m => m.period === "daily").map(view) },
    weekly: { endsAt: periods.weekly.endsAt, missions: MISSIONS.filter(m => m.period === "weekly").map(view) },
  };
}

/**
 * Claims a completed mission for its current period. Returns
 * { reward, user } or throws an Error carrying an HTTP `status`.
 */
async function claimMission(user, key) {
  const mission = BY_KEY[key];
  if (!mission) throw Object.assign(new Error("Misiune necunoscută."), { status: 404 });
  const period = currentPeriod(mission.period).key;
  const where = { userId_key_period: { userId: user.id, key, period } };

  const row = await prisma.missionProgress.findUnique({ where });
  if (!row || row.progress < mission.target) {
    throw Object.assign(new Error("Misiunea nu este încă îndeplinită."), { status: 409 });
  }
  if (row.claimedAt) throw Object.assign(new Error("Recompensa a fost deja colectată."), { status: 409 });

  const reward = mission.reward(user.level);
  const updated = await prisma.$transaction(async (tx) => {
    // Guarded on claimedAt so two simultaneous claims can't both pay out.
    const marked = await tx.missionProgress.updateMany({
      where: { id: row.id, claimedAt: null },
      data: { claimedAt: new Date() },
    });
    if (marked.count !== 1) throw Object.assign(new Error("Recompensa a fost deja colectată."), { status: 409 });
    return tx.user.update({
      where: { id: user.id },
      data: {
        cash: { increment: reward.cash || 0 },
        tokens: { increment: reward.tokens || 0 },
        energy: { increment: reward.energy || 0 },
      },
    });
  });

  trackFeature("MISSION_CLAIM");
  trackEconomy("MISSION_REWARD", { cash: reward.cash || 0, tokens: reward.tokens || 0 });
  return { reward, user: updated };
}

module.exports = { MISSIONS, bumpMissions, listMissions, claimMission, currentPeriod };
