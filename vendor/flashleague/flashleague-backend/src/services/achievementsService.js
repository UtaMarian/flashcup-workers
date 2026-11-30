const prisma = require("../config/db");
const { trackFeature, trackEconomy } = require("./analyticsService");

/* ---------------------------------------------------------
   ACHIEVEMENTS — permanent sticker badges shown on a player's profile.

   Each one is a threshold on a career stat. They are evaluated
   lazily, whenever somebody looks (own list or public profile):
   syncAchievements() compares the stats with the thresholds and
   stores a row for anything newly reached. Once stored a badge
   is never taken away, even if the stat it came from can drop
   (a login streak, for example).

   Every badge has a tier and a one-time reward the owner claims
   (claimAchievementReward). LEVEL_* badges are the prestige line.
--------------------------------------------------------- */

const TIER_REWARD = {
  BRONZE: { cash: 200, tokens: 1 },
  SILVER: { cash: 500, tokens: 3 },
  GOLD: { cash: 1500, tokens: 5 },
  LEGEND: { cash: 5000, tokens: 15 },
};

const a = (key, stat, min, tier, reward = TIER_REWARD[tier]) => ({ key, stat, min, tier, reward });

// Order = display order. Keys are stored in the DB — never rename one.
const ACHIEVEMENTS = [
  // Prestige — level milestones (cap is 150, utils/xp.js MAX_LEVEL)
  a("LEVEL_10", "level", 10, "BRONZE"),
  a("LEVEL_25", "level", 25, "SILVER"),
  a("LEVEL_50", "level", 50, "GOLD"),
  a("LEVEL_100", "level", 100, "LEGEND", { cash: 10000, tokens: 25 }),
  a("LEVEL_150", "level", 150, "LEGEND", { cash: 25000, tokens: 50 }),
  // On the pitch
  a("GOALS_1", "goals", 1, "BRONZE"),
  a("GOALS_10", "goals", 10, "SILVER"),
  a("GOALS_50", "goals", 50, "GOLD"),
  a("GOALS_100", "goals", 100, "LEGEND"),
  a("ASSISTS_1", "assists", 1, "BRONZE"),
  a("ASSISTS_10", "assists", 10, "SILVER"),
  a("ASSISTS_50", "assists", 50, "GOLD"),
  a("MATCHES_10", "matches", 10, "BRONZE"),
  a("MATCHES_50", "matches", 50, "SILVER"),
  a("MATCHES_200", "matches", 200, "GOLD"),
  a("MVP_1", "mvp", 1, "SILVER"),
  a("MVP_5", "mvp", 5, "GOLD"),
  a("TROPHY_1", "trophies", 1, "GOLD"),
  a("TROPHY_3", "trophies", 3, "LEGEND"),
  // In the stands
  a("CHOREO_1", "choreographies", 1, "BRONZE"),
  a("CHOREO_10", "choreographies", 10, "SILVER"),
  a("CHOREO_50", "choreographies", 50, "GOLD"),
  a("CHANT_1", "chants", 1, "BRONZE"),
  a("CHANT_25", "chants", 25, "SILVER"),
  a("CHANT_100", "chants", 100, "GOLD"),
  a("LIVE_1", "liveMatches", 1, "BRONZE"),
  a("LIVE_10", "liveMatches", 10, "SILVER"),
  a("LIVE_50", "liveMatches", 50, "GOLD"),
  a("PRED_WON_1", "predictionsWon", 1, "BRONZE"),
  a("PRED_WON_10", "predictionsWon", 10, "SILVER"),
  a("PRED_WON_50", "predictionsWon", 50, "GOLD"),
  a("STREAK_3", "giftStreak", 3, "BRONZE"),
  a("STREAK_7", "giftStreak", 7, "GOLD"),
  a("MANAGER", "manager", 1, "GOLD"),
];
const BY_KEY = Object.fromEntries(ACHIEVEMENTS.map(x => [x.key, x]));

async function statsFor(user) {
  const [trophies, predictionsWon, choreographies, chants, liveRows] = await Promise.all([
    prisma.trophyPlayer.count({ where: { userId: user.id } }),
    prisma.prediction.count({ where: { userId: user.id, outcome: "WON" } }),
    prisma.choreography.count({ where: { authorId: user.id } }),
    prisma.matchChant.count({ where: { userId: user.id } }),
    // Live matches "attended" = distinct matches the player chanted or chatted in.
    prisma.$queryRaw`
      SELECT COUNT(*)::int AS n FROM (
        SELECT "matchId" FROM "MatchChant" WHERE "userId" = ${user.id}
        UNION SELECT "matchId" FROM "MatchChatMessage" WHERE "userId" = ${user.id}
      ) m`,
  ]);
  return {
    goals: user.totalGoals, assists: user.totalAssists, matches: user.totalMatches,
    mvp: user.mvpCount, level: user.level, giftStreak: user.giftStreak || 0,
    manager: user.managerElectedAt || user.role === "MANAGER" ? 1 : 0,
    trophies, predictionsWon, choreographies, chants, liveMatches: liveRows[0]?.n || 0,
  };
}

/**
 * Stores any newly reached achievements for `user` (a full User row) and
 * returns the whole catalogue:
 * [{ key, stat, min, tier, reward, value, unlockedAt | null, rewardClaimedAt | null }].
 */
async function syncAchievements(user) {
  const [stats, existing] = await Promise.all([
    statsFor(user),
    prisma.achievement.findMany({ where: { userId: user.id } }),
  ]);
  const rows = Object.fromEntries(existing.map(r => [r.key, r]));

  const fresh = ACHIEVEMENTS.filter(x => !rows[x.key] && stats[x.stat] >= x.min);
  if (fresh.length) {
    const now = new Date();
    await prisma.achievement.createMany({
      data: fresh.map(x => ({ userId: user.id, key: x.key, unlockedAt: now })),
      skipDuplicates: true,
    });
    for (const x of fresh) rows[x.key] = { unlockedAt: now, rewardClaimedAt: null };
  }

  return ACHIEVEMENTS.map(x => ({
    key: x.key,
    stat: x.stat,
    min: x.min,
    tier: x.tier,
    reward: x.reward,
    value: Math.min(x.min, stats[x.stat]),
    unlockedAt: rows[x.key]?.unlockedAt || null,
    rewardClaimedAt: rows[x.key]?.rewardClaimedAt || null,
  }));
}

/**
 * Pays out one unlocked badge's reward, once. Guarded on rewardClaimedAt so a
 * double tap can't collect twice. Returns { reward, user }.
 */
async function claimAchievementReward(user, key) {
  const def = BY_KEY[key];
  if (!def) throw Object.assign(new Error("Realizare inexistentă."), { status: 404 });
  await syncAchievements(user); // unlock it first if it was just reached

  const updated = await prisma.$transaction(async (tx) => {
    const marked = await tx.achievement.updateMany({
      where: { userId: user.id, key, rewardClaimedAt: null },
      data: { rewardClaimedAt: new Date() },
    });
    if (marked.count !== 1) {
      const row = await tx.achievement.findUnique({ where: { userId_key: { userId: user.id, key } } });
      throw Object.assign(new Error(row ? "Recompensa a fost deja colectată." : "Încă nu ai deblocat această realizare."), { status: 409 });
    }
    return tx.user.update({
      where: { id: user.id },
      data: { cash: { increment: def.reward.cash || 0 }, tokens: { increment: def.reward.tokens || 0 } },
    });
  });
  trackFeature("ACHIEVEMENT_CLAIM");
  trackEconomy("ACHIEVEMENT", def.reward);
  return { reward: def.reward, user: updated };
}

module.exports = { ACHIEVEMENTS, TIER_REWARD, syncAchievements, claimAchievementReward };
