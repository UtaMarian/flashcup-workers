const prisma = require("../config/db");

/* ---------------------------------------------------------
   ACHIEVEMENTS — permanent badges shown on a player's profile.

   Each one is a threshold on a career stat. They are evaluated
   lazily, whenever somebody looks (own list or public profile):
   syncAchievements() compares the stats with the thresholds and
   stores a row for anything newly reached. Once stored a badge
   is never taken away, even if the stat it came from can drop
   (a login streak, for example).
--------------------------------------------------------- */

const ACHIEVEMENTS = [
  { key: "GOALS_1", stat: "goals", min: 1 },
  { key: "GOALS_10", stat: "goals", min: 10 },
  { key: "GOALS_50", stat: "goals", min: 50 },
  { key: "ASSISTS_10", stat: "assists", min: 10 },
  { key: "MATCHES_10", stat: "matches", min: 10 },
  { key: "MATCHES_50", stat: "matches", min: 50 },
  { key: "MVP_1", stat: "mvp", min: 1 },
  { key: "MVP_5", stat: "mvp", min: 5 },
  { key: "LEVEL_10", stat: "level", min: 10 },
  { key: "LEVEL_25", stat: "level", min: 25 },
  { key: "LEVEL_50", stat: "level", min: 50 },
  { key: "TROPHY_1", stat: "trophies", min: 1 },
  { key: "TROPHY_3", stat: "trophies", min: 3 },
  { key: "PRED_WON_10", stat: "predictionsWon", min: 10 },
  { key: "PRED_WON_50", stat: "predictionsWon", min: 50 },
  { key: "CHOREO_10", stat: "choreographies", min: 10 },
  { key: "STREAK_7", stat: "giftStreak", min: 7 },
  { key: "MANAGER", stat: "manager", min: 1 },
];

async function statsFor(user) {
  const [trophies, predictionsWon, choreographies] = await Promise.all([
    prisma.trophyPlayer.count({ where: { userId: user.id } }),
    prisma.prediction.count({ where: { userId: user.id, outcome: "WON" } }),
    prisma.choreography.count({ where: { authorId: user.id } }),
  ]);
  return {
    goals: user.totalGoals, assists: user.totalAssists, matches: user.totalMatches,
    mvp: user.mvpCount, level: user.level, giftStreak: user.giftStreak || 0,
    manager: user.managerElectedAt || user.role === "MANAGER" ? 1 : 0,
    trophies, predictionsWon, choreographies,
  };
}

/**
 * Stores any newly reached achievements for `user` (a full User row) and
 * returns the whole catalogue: [{ key, min, value, unlockedAt | null }].
 */
async function syncAchievements(user) {
  const [stats, existing] = await Promise.all([
    statsFor(user),
    prisma.achievement.findMany({ where: { userId: user.id } }),
  ]);
  const unlockedAt = Object.fromEntries(existing.map(a => [a.key, a.unlockedAt]));

  const fresh = ACHIEVEMENTS.filter(a => !unlockedAt[a.key] && stats[a.stat] >= a.min);
  if (fresh.length) {
    const now = new Date();
    await prisma.achievement.createMany({
      data: fresh.map(a => ({ userId: user.id, key: a.key, unlockedAt: now })),
      skipDuplicates: true,
    });
    for (const a of fresh) unlockedAt[a.key] = now;
  }

  return ACHIEVEMENTS.map(a => ({
    key: a.key,
    min: a.min,
    value: Math.min(a.min, stats[a.stat]),
    unlockedAt: unlockedAt[a.key] || null,
  }));
}

module.exports = { ACHIEVEMENTS, syncAchievements };
