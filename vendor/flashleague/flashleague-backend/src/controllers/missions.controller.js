const { levelFromTotalXp } = require("../utils/xp");
const { listMissions, claimMission } = require("../services/missionsService");
const { syncAchievements, claimAchievementReward } = require("../services/achievementsService");

function publicUser(user) {
  const { passwordHash, ...rest } = user;
  return rest;
}

// GET /api/missions/me
// The caller's daily + weekly missions for the current periods.
async function getMyMissions(req, res, next) {
  try {
    res.json(await listMissions(req.user));
  } catch (err) {
    next(err);
  }
}

// POST /api/missions/:key/claim
// Collects the reward of a completed mission (once per period).
async function claim(req, res, next) {
  try {
    const { reward, user } = await claimMission(req.user, req.params.key);
    res.json({ reward, user: publicUser(user), progression: levelFromTotalXp(user.xp) });
  } catch (err) {
    next(err);
  }
}

// GET /api/missions/achievements
// The caller's achievement catalogue (unlocking anything newly reached).
async function getMyAchievements(req, res, next) {
  try {
    res.json({ achievements: await syncAchievements(req.user) });
  } catch (err) {
    next(err);
  }
}

// POST /api/missions/achievements/:key/claim
// Collects an unlocked achievement's one-time reward.
async function claimAchievement(req, res, next) {
  try {
    const { reward, user } = await claimAchievementReward(req.user, req.params.key);
    res.json({
      reward, user: publicUser(user), progression: levelFromTotalXp(user.xp),
      achievements: await syncAchievements(user),
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { getMyMissions, claim, getMyAchievements, claimAchievement };
