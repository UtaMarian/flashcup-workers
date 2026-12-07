const prisma = require("../config/db");
const logger = require("../config/logger");
const { trackFeature, trackEconomy } = require("./analyticsService");
const { currentPeriod } = require("./missionsService");
const { levelFromTotalXp } = require("../utils/xp");
const { enqueueLevelUps } = require("./rewardService");

/* ---------------------------------------------------------
   SEASON PASS — a free reward track that lasts one season.

   Players earn Pass Points (PP) by playing. Every PP_PER_LEVEL points
   unlock the next level; its reward (cash / tokens / energy / XP) is
   collected by hand, one level at a time or all at once. Reaching
   the last level is the prize: a permanent "Season Pass completed"
   distinction in the player's trophy cabinet.

   Tuning: 30 levels × 100 PP = 3,000 PP. There is no daily cap: PP
   follow activity (login 20 + daily missions ~90 + a few matches), so a
   player who logs in and plays every day lands around 150–250 PP/day
   (+ 400/week from weekly missions) and finishes in ~12–15 days of a
   ~28-day season; heavier players finish sooner.

   Grants are idempotent: every one is logged with a (source, refKey)
   unique, so the same match, mission or login day never pays twice.
   A grant never throws — the pass is a bonus layer and must not fail
   the match / training / claim that triggered it.
--------------------------------------------------------- */

const PP_PER_LEVEL = 100;
const LEVEL_COUNT = 30;

/** PP per occurrence. */
const SOURCES = {
  LOGIN: { points: 20, period: "daily" },
  MISSION_DAILY: { points: 30, period: "daily" },
  MISSION_WEEKLY: { points: 100, period: "weekly" },
  MATCH: { points: 30, period: "daily" },
  WIN: { points: 15, period: "daily" },
  GOAL: { points: 10, period: "daily" },
  ASSIST: { points: 5, period: "daily" },
  MVP: { points: 30, period: "daily" },
  PREDICTION: { points: 5, period: "daily" },
  LEVEL_UP: { points: 25, period: "daily" },
};

/** Reward kinds a level can carry, in display order. */
const REWARD_KINDS = ["cash", "tokens", "energy", "xp"];
const MAX_REWARD = { cash: 1000000, tokens: 1000, energy: 1000, xp: 100000 };

// [cash, tokens, energy, xp] per level. A mix of single and combo rewards;
// every fifth level is a milestone with tokens, level 30 is the big one
// (and the distinction).
const DEFAULT_TRACK = [
  [150, 0, 0, 0], [0, 0, 0, 150], [0, 0, 15, 0], [200, 0, 0, 100], [250, 1, 0, 0],
  [0, 0, 0, 250], [150, 0, 20, 0], [300, 0, 0, 0], [0, 0, 10, 300], [400, 2, 0, 0],
  [300, 0, 0, 150], [0, 0, 25, 0], [0, 0, 0, 400], [400, 0, 15, 0], [0, 2, 0, 400],
  [450, 0, 0, 0], [0, 0, 15, 500], [200, 0, 30, 0], [500, 0, 0, 250], [600, 3, 20, 0],
  [0, 0, 0, 600], [550, 0, 20, 0], [0, 0, 35, 0], [300, 0, 0, 700], [0, 3, 0, 500],
  [700, 0, 0, 0], [0, 0, 30, 400], [800, 1, 0, 0], [0, 0, 25, 1000], [2500, 5, 50, 1500],
];

/** The built-in reward track. */
function defaultLevels() {
  return DEFAULT_TRACK.map(([cash, tokens, energy, xp], i) => ({ level: i + 1, cash, tokens, energy, xp }));
}

/** Validates and normalizes an admin-supplied track: exactly LEVEL_COUNT levels, whole non-negative amounts. */
function normalizeLevels(input) {
  if (!Array.isArray(input) || input.length !== LEVEL_COUNT) {
    throw Object.assign(new Error(`Pass-ul trebuie să aibă exact ${LEVEL_COUNT} de niveluri.`), { status: 400 });
  }
  const byLevel = new Map();
  for (const row of input) {
    const level = Number(row?.level);
    if (!Number.isInteger(level) || level < 1 || level > LEVEL_COUNT || byLevel.has(level)) {
      throw Object.assign(new Error("Niveluri invalide sau duplicate."), { status: 400 });
    }
    const out = { level };
    for (const k of REWARD_KINDS) {
      const n = Math.round(Number(row[k] ?? 0));
      if (!Number.isFinite(n) || n < 0 || n > MAX_REWARD[k]) {
        throw Object.assign(new Error(`Valoare invalidă la nivelul ${level} (${k}).`), { status: 400 });
      }
      out[k] = n;
    }
    byLevel.set(level, out);
  }
  return [...byLevel.values()].sort((a, b) => a.level - b.level);
}

function parseLevels(json) {
  if (!json) return defaultLevels();
  try { return normalizeLevels(JSON.parse(json)); } catch { return defaultLevels(); }
}

const levelFor = (points) => Math.min(LEVEL_COUNT, Math.floor(points / PP_PER_LEVEL));
const MAX_POINTS = PP_PER_LEVEL * LEVEL_COUNT;

function findActivePass(client = prisma) {
  return client.seasonPass.findFirst({ where: { status: "ACTIVE" }, orderBy: { seasonNumber: "desc" } });
}

/* ---------------- earning ---------------- */

/**
 * Grants `count` × SOURCES[source].points PP to `userId` in the active pass,
 * once per (source, refKey). Returns the PP actually granted (0 when nothing).
 */
async function awardPoints(userId, source, refKey, { count = 1 } = {}) {
  const def = SOURCES[source];
  if (!def || !userId || count <= 0) return 0;
  try {
    const pass = await findActivePass();
    if (!pass) return 0;
    const dayKey = currentPeriod("daily").key;
    const wanted = def.points * count;

    return await prisma.$transaction(async (tx) => {
      // Idempotency first: a repeat of the same grant inserts nothing.
      const inserted = await tx.$executeRaw`
        INSERT INTO "SeasonPassPointLog" ("id", "passId", "userId", "source", "refKey", "points", "dayKey")
        VALUES (${`spl_${pass.id}_${userId}_${source}_${refKey}`.slice(0, 190)}, ${pass.id}, ${userId}, ${source}, ${String(refKey)}, 0, ${dayKey})
        ON CONFLICT ("passId", "userId", "source", "refKey") DO NOTHING`;
      if (inserted === 0) return 0;

      // Lock (or create) the progress row so concurrent grants add up correctly.
      await tx.$executeRaw`
        INSERT INTO "SeasonPassProgress" ("id", "passId", "userId", "updatedAt")
        VALUES (${`spp_${pass.id}_${userId}`.slice(0, 190)}, ${pass.id}, ${userId}, NOW())
        ON CONFLICT ("passId", "userId") DO NOTHING`;
      const [row] = await tx.$queryRaw`
        SELECT "id", "points", "dayKey", "dayPoints", "completedAt" FROM "SeasonPassProgress"
        WHERE "passId" = ${pass.id} AND "userId" = ${userId} FOR UPDATE`;

      const usedToday = row.dayKey === dayKey ? row.dayPoints : 0;
      const granted = Math.min(wanted, Math.max(0, MAX_POINTS - row.points));

      await tx.seasonPassPointLog.update({
        where: { passId_userId_source_refKey: { passId: pass.id, userId, source, refKey: String(refKey) } },
        data: { points: granted },
      });
      if (granted === 0 && row.dayKey === dayKey) return 0;

      const points = row.points + granted;
      await tx.seasonPassProgress.update({
        where: { id: row.id },
        data: {
          points,
          dayKey,
          dayPoints: usedToday + granted,
          ...(points >= MAX_POINTS && !row.completedAt ? { completedAt: new Date() } : {}),
        },
      });
      return granted;
    });
  } catch (err) {
    logger.warn({ err: err.message, userId, source, refKey }, "[seasonPass] award failed");
    return 0;
  }
}

// userId -> day of the last LOGIN grant made by this process, so an active
// player costs one grant attempt per day, not one per request.
const loginSeen = new Map();

/** Daily-login PP, called from the auth middleware. Fire-and-forget. */
function markDailyLogin(user) {
  if (!user || user.isBot || user.role === "ADMIN") return;
  const day = currentPeriod("daily").key;
  if (loginSeen.get(user.id) === day) return;
  if (loginSeen.size > 100000) loginSeen.clear();
  loginSeen.set(user.id, day);
  awardPoints(user.id, "LOGIN", day).catch(() => loginSeen.delete(user.id));
}

/** LEVEL_UP PP for every player level crossed from `prevLevel` to `newLevel`. */
async function awardLevelUps(userId, prevLevel, newLevel) {
  for (let lvl = prevLevel + 1; lvl <= newLevel; lvl++) await awardPoints(userId, "LEVEL_UP", `L${lvl}`);
}

/**
 * Match PP for one finalized match: appearance + win for every real player
 * in the squad, goals / assists, and the MVP. `participants` are
 * { id, isBot, teamId }.
 */
async function awardMatchPoints({ matchId, winnerTeamId, participants, scorerCounts, assistCounts, mvpId }) {
  for (const p of participants) {
    if (p.isBot) continue;
    await awardPoints(p.id, "MATCH", matchId);
    if (winnerTeamId && p.teamId === winnerTeamId) await awardPoints(p.id, "WIN", matchId);
    const goals = scorerCounts.get(p.id) || 0;
    const assists = assistCounts.get(p.id) || 0;
    if (goals) await awardPoints(p.id, "GOAL", matchId, { count: goals });
    if (assists) await awardPoints(p.id, "ASSIST", matchId, { count: assists });
  }
  if (mvpId) await awardPoints(mvpId, "MVP", matchId);
}

/* ---------------- lifecycle ---------------- */

/** The reward track the next pass will be launched with (admin template). */
async function getTemplate() {
  const { getGameSettings } = require("./settingsService");
  const settings = await getGameSettings();
  return { levels: parseLevels(settings.seasonPassLevelsJson), custom: !!settings.seasonPassLevelsJson };
}

async function saveTemplate(levels) {
  const { getGameSettings } = require("./settingsService");
  await getGameSettings();
  const normalized = normalizeLevels(levels);
  await prisma.gameSettings.update({ where: { id: 1 }, data: { seasonPassLevelsJson: JSON.stringify(normalized) } });
  return normalized;
}

async function resetTemplate() {
  const { getGameSettings } = require("./settingsService");
  await getGameSettings();
  await prisma.gameSettings.update({ where: { id: 1 }, data: { seasonPassLevelsJson: null } });
  return defaultLevels();
}

/**
 * Launches the pass of an ACTIVE season from the current template.
 * Idempotent: returns the existing pass if the season already has one.
 */
async function launchPassForSeason(season) {
  if (!season || season.status !== "ACTIVE") {
    throw Object.assign(new Error("Pass-ul se poate lansa doar pentru un sezon activ."), { status: 409 });
  }
  const existing = await prisma.seasonPass.findUnique({ where: { seasonId: season.id } });
  if (existing) return existing;
  const { levels } = await getTemplate();
  try {
    return await prisma.seasonPass.create({
      data: { seasonId: season.id, seasonNumber: season.number, levelsJson: JSON.stringify(levels) },
    });
  } catch (err) {
    if (err.code === "P2002") return prisma.seasonPass.findUnique({ where: { seasonId: season.id } });
    throw err;
  }
}

/** Launches the pass of the ACTIVE season (admin button, and startNewSeason). */
async function launchCurrentPass() {
  const season = await prisma.season.findFirst({ where: { status: "ACTIVE" }, orderBy: { number: "desc" } });
  if (!season) throw Object.assign(new Error("Nu există un sezon activ."), { status: 409 });
  return launchPassForSeason(season);
}

/** Closes every ACTIVE pass (season close). Unclaimed rewards stay collectable. */
async function closeActivePasses() {
  return prisma.seasonPass.updateMany({ where: { status: "ACTIVE" }, data: { status: "CLOSED", closedAt: new Date() } });
}

/* ---------------- views ---------------- */

function passView(pass, progress) {
  const levels = parseLevels(pass.levelsJson);
  const points = progress?.points || 0;
  const reached = levelFor(points);
  const claimed = new Set((progress?.claims || []).map(c => c.level));
  return {
    id: pass.id,
    seasonNumber: pass.seasonNumber,
    status: pass.status,
    startedAt: pass.startedAt,
    closedAt: pass.closedAt,
    points,
    level: reached,
    completedAt: progress?.completedAt || null,
    levels: levels.map(l => ({ ...l, reached: l.level <= reached, claimed: claimed.has(l.level) })),
    unclaimed: levels.filter(l => l.level <= reached && !claimed.has(l.level)).length,
  };
}

const PROGRESS_INCLUDE = { claims: { select: { level: true } } };

/** GET /season-pass/me — the active pass (or the latest closed one) with the caller's progress. */
async function getMyPass(user) {
  const pass = await findActivePass() || await prisma.seasonPass.findFirst({ orderBy: { seasonNumber: "desc" } });
  const rules = { ppPerLevel: PP_PER_LEVEL, levelCount: LEVEL_COUNT, sources: SOURCES };
  if (!pass) return { pass: null, rules };

  const dayKey = currentPeriod("daily").key;
  const [progress, recent] = await Promise.all([
    prisma.seasonPassProgress.findUnique({
      where: { passId_userId: { passId: pass.id, userId: user.id } },
      include: PROGRESS_INCLUDE,
    }),
    prisma.seasonPassPointLog.findMany({
      where: { passId: pass.id, userId: user.id, points: { gt: 0 } },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { source: true, points: true, createdAt: true },
    }),
  ]);
  const view = passView(pass, progress);
  const today = progress?.dayKey === dayKey ? progress.dayPoints : 0;
  return { pass: { ...view, today, recent }, rules };
}

/** Unclaimed levels of CLOSED passes — shown in the dashboard's rewards panel. */
async function listUnclaimedClosed(userId) {
  const rows = await prisma.seasonPassProgress.findMany({
    where: { userId, pass: { status: "CLOSED" }, points: { gte: PP_PER_LEVEL } },
    include: { ...PROGRESS_INCLUDE, pass: true },
    orderBy: { pass: { seasonNumber: "desc" } },
  });
  const out = [];
  for (const row of rows) {
    const view = passView(row.pass, row);
    const pending = view.levels.filter(l => l.reached && !l.claimed);
    if (!pending.length) continue;
    const sum = (k) => pending.reduce((s, l) => s + l[k], 0);
    out.push({
      passId: row.pass.id, seasonNumber: row.pass.seasonNumber, levels: pending.length,
      cash: sum("cash"), tokens: sum("tokens"), energy: sum("energy"), xp: sum("xp"), completed: !!row.completedAt,
    });
  }
  return out;
}

/* ---------------- collecting ---------------- */

/**
 * Collects `levels` (an array, or "all") of a pass for `user`. Each level is
 * paid at most once (unique claim row); levels already collected or not yet
 * reached are skipped. Works on ACTIVE and CLOSED passes. XP rewards can
 * level the player up: level-up payouts are queued like after a match.
 */
async function claimLevels(user, passId, levels) {
  const pass = await prisma.seasonPass.findUnique({ where: { id: passId } });
  if (!pass) throw Object.assign(new Error("Pass-ul nu există."), { status: 404 });
  const progress = await prisma.seasonPassProgress.findUnique({
    where: { passId_userId: { passId, userId: user.id } },
    include: PROGRESS_INCLUDE,
  });
  const view = passView(pass, progress);
  const wanted = levels === "all" ? null : new Set(levels.map(Number));
  const todo = view.levels.filter(l => l.reached && !l.claimed && (!wanted || wanted.has(l.level)));
  if (!todo.length) {
    throw Object.assign(new Error(levels === "all" ? "Nu ai recompense de colectat." : "Recompensa nu este disponibilă sau a fost deja colectată."), { status: 409 });
  }

  const result = await prisma.$transaction(async (tx) => {
    const paid = [];
    for (const l of todo) {
      const r = await tx.$executeRaw`
        INSERT INTO "SeasonPassClaim" ("id", "progressId", "level", "cash", "tokens", "energy", "xp")
        VALUES (${`spc_${progress.id}_${l.level}`.slice(0, 190)}, ${progress.id}, ${l.level}, ${l.cash}, ${l.tokens}, ${l.energy}, ${l.xp})
        ON CONFLICT ("progressId", "level") DO NOTHING`;
      if (r === 1) paid.push(l);
    }
    if (!paid.length) throw Object.assign(new Error("Recompensa a fost deja colectată."), { status: 409 });
    const total = Object.fromEntries(REWARD_KINDS.map(k => [k, paid.reduce((s, l) => s + l[k], 0)]));
    let updated = await tx.user.update({
      where: { id: user.id },
      data: {
        cash: { increment: total.cash }, tokens: { increment: total.tokens },
        energy: { increment: total.energy }, xp: { increment: total.xp },
      },
    });
    let levelUp = null;
    const derived = levelFromTotalXp(updated.xp);
    if (derived.level > updated.level) {
      levelUp = { from: updated.level, to: derived.level };
      updated = await tx.user.update({ where: { id: user.id }, data: { level: derived.level } });
      await enqueueLevelUps(tx, user.id, levelUp.from, levelUp.to);
    }
    return { paid, total, user: updated, levelUp };
  });

  if (result.levelUp) await awardLevelUps(user.id, result.levelUp.from, result.levelUp.to);
  trackFeature("SEASON_PASS_CLAIM");
  trackEconomy("SEASON_PASS", { cash: result.total.cash, tokens: result.total.tokens, energy: result.total.energy });
  return { levels: result.paid.map(l => l.level), reward: result.total, user: result.user };
}

/* ---------------- profile ---------------- */

/** Completed passes of a player — the trophy-cabinet distinctions. */
async function completedPasses(userId) {
  const rows = await prisma.seasonPassProgress.findMany({
    where: { userId, completedAt: { not: null } },
    select: { completedAt: true, pass: { select: { seasonNumber: true } } },
    orderBy: { completedAt: "desc" },
  });
  return rows.map(r => ({ seasonNumber: r.pass.seasonNumber, completedAt: r.completedAt }));
}

/* ---------------- admin ---------------- */

async function adminOverview() {
  const [template, active, season, passes] = await Promise.all([
    getTemplate(),
    findActivePass(),
    prisma.season.findFirst({ where: { status: { in: ["ACTIVE", "OFF_SEASON"] } }, orderBy: { number: "desc" } }),
    prisma.seasonPass.findMany({ orderBy: { seasonNumber: "desc" }, take: 10 }),
  ]);
  const stats = await Promise.all(passes.map(async (p) => {
    const [players, completed] = await Promise.all([
      prisma.seasonPassProgress.count({ where: { passId: p.id, points: { gt: 0 } } }),
      prisma.seasonPassProgress.count({ where: { passId: p.id, completedAt: { not: null } } }),
    ]);
    return { id: p.id, seasonNumber: p.seasonNumber, status: p.status, startedAt: p.startedAt, closedAt: p.closedAt, players, completed };
  }));
  return {
    template,
    defaults: defaultLevels(),
    active: active ? { ...active, levels: parseLevels(active.levelsJson) } : null,
    season: season ? { id: season.id, number: season.number, status: season.status } : null,
    canLaunch: !!season && season.status === "ACTIVE" && !active && !passes.some(p => p.seasonNumber === season.number),
    passes: stats,
    rules: { ppPerLevel: PP_PER_LEVEL, levelCount: LEVEL_COUNT, sources: SOURCES },
  };
}

module.exports = {
  PP_PER_LEVEL, LEVEL_COUNT, SOURCES, REWARD_KINDS,
  defaultLevels, normalizeLevels,
  awardPoints, markDailyLogin, awardLevelUps, awardMatchPoints,
  getTemplate, saveTemplate, resetTemplate,
  launchPassForSeason, launchCurrentPass, closeActivePasses,
  getMyPass, listUnclaimedClosed, claimLevels, completedPasses, adminOverview,
};
