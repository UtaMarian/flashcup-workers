// Live match broadcasts.
//
// Timeline of a match (GameSettings.liveMatchMinutes, default 15 real minutes):
//
//   kickoff ── seg 1 (0'-30') ── seg 2 (30'-60') ── seg 3 (60'-90') ── final whistle
//
// At kickoff the base result is simulated exactly as before (runKickoff) but
// kept server-side in Match.liveStateJson; clients only ever receive the
// events whose minute has been reached. Fans chant during segments 1 and 2;
// when the next segment opens, the louder side (more chants in the previous
// segment) gets a small chance of an extra "crowd goal" in it. At the end the
// match is finalized through the normal payout path (persistFinalResult).
//
// Segment openings and the final whistle are driven by the worker's
// once-a-minute tick (runLiveTick); everything else is computed from time.

const prisma = require("../config/db");
const logger = require("../config/logger");
const { buildCrowdGoal } = require("../utils/matchSim");
const { getGameSettings } = require("./settingsService");
const { runKickoff, persistFinalResult, simulateAndPersistMatch, MATCH_INCLUDE } = require("./matchService");

const MATCH_MINUTES = 90;
const SEGMENT_MINUTES = 30;
const CHANT_SEGMENTS = [1, 2]; // chants in segment 3 would have no "next segment" to affect
const MAX_CHANTS_PER_MATCH = 3;
const CHANT_ENERGY_COST = 5;
const CROWD_GOAL_STEP = 0.05; // chance per sqrt(chant lead)…
const CROWD_GOAL_MAX = 0.25; // …capped here

// The kickoff snapshot keeps what the simulation reads (attributes, level,
// energy, position, traits, names, plus anything squadService adds) and drops
// account data — secrets and personal details never land in liveStateJson.
const SNAPSHOT_DROP = new Set([
  "email", "passwordHash", "googleId", "facebookId", "avatarUrl", "authProvider", "emailVerifiedAt",
  "emailVerifyCodeHash", "emailVerifyExpiresAt", "emailVerifySentAt", "emailVerifyAttempts",
  "passwordResetCodeHash", "passwordResetExpiresAt", "passwordResetSentAt", "passwordResetAttempts",
  "role", "status", "xp", "lastEnergyRegenAt", "lastDailyBonusAt", "lastDailyGiftAt", "giftStreak",
  "starterPackClaimedAt", "tutorialSeenAt", "managerElectedAt", "pageTipsSeenJson", "totalGoals",
  "totalAssists", "totalMatches", "mvpCount", "cash", "tokens", "registeredAt", "lastLoginAt", "bannedAt",
  "bannedReason", "referralCode", "createdAt", "updatedAt",
]);
const slimSquad = (squad) => squad.map(p => Object.fromEntries(Object.entries(p).filter(([k]) => !SNAPSHOT_DROP.has(k))));

/** Current broadcast minute (0-90) of a LIVE match. */
function liveMinute(match, now = Date.now()) {
  const start = new Date(match.liveStartedAt).getTime();
  const end = new Date(match.liveEndsAt).getTime();
  if (!(end > start)) return MATCH_MINUTES;
  return Math.max(0, Math.min(MATCH_MINUTES, ((now - start) / (end - start)) * MATCH_MINUTES));
}

const segmentOf = (minute) => Math.min(3, Math.floor(minute / SEGMENT_MINUTES) + 1);

/** Crowd-goal chance for the side leading the chant count by `lead`. */
function crowdGoalChance(lead) {
  return lead > 0 ? Math.min(CROWD_GOAL_MAX, CROWD_GOAL_STEP * Math.sqrt(lead)) : 0;
}

async function chantCounts(matchId, segment, homeTeamId, awayTeamId) {
  const rows = await prisma.matchChant.groupBy({
    by: ["teamId"], where: { matchId, segment }, _count: { _all: true },
  });
  const of = (teamId) => rows.find(r => r.teamId === teamId)?._count._all || 0;
  return { home: of(homeTeamId), away: of(awayTeamId) };
}

/** Kicks off a SCHEDULED match into a live broadcast window. */
async function startLiveMatch(matchId, minutes) {
  const match = await prisma.match.findUnique({ where: { id: matchId }, include: MATCH_INCLUDE });
  if (!match || match.status !== "SCHEDULED") return null;

  const kick = await runKickoff(match);
  const now = new Date();
  const state = {
    v: 1,
    result: kick.result,
    homeSquad: slimSquad(kick.homeSquad),
    awaySquad: slimSquad(kick.awaySquad),
    homeTactics: kick.homeTactics,
    awayTactics: kick.awayTactics,
    homeRoles: kick.homeRoles,
    awayRoles: kick.awayRoles,
    participants: kick.participants,
    segmentsResolved: [1], // segment 1 has no previous segment to draw crowd power from
    crowd: [], // [{ segment, home, away, chance, side, scored }]
  };

  const started = await prisma.match.updateMany({
    where: { id: match.id, status: "SCHEDULED" },
    data: {
      status: "LIVE",
      liveStartedAt: now,
      liveEndsAt: new Date(now.getTime() + minutes * 60 * 1000),
      liveStateJson: JSON.stringify(state),
    },
  });
  return started.count ? match.id : null;
}

/**
 * Opens every segment whose start minute has been reached: counts the
 * previous segment's chants and maybe adds a crowd goal. Idempotent — a
 * segment is resolved once (tracked in state.segmentsResolved).
 */
async function resolveSegments(match, state, upToMinute) {
  let changed = false;
  for (const seg of [2, 3]) {
    if (upToMinute < (seg - 1) * SEGMENT_MINUTES || state.segmentsResolved.includes(seg)) continue;
    const counts = await chantCounts(match.id, seg - 1, match.homeTeamId, match.awayTeamId);
    const lead = Math.abs(counts.home - counts.away);
    const side = counts.home > counts.away ? "HOME" : counts.away > counts.home ? "AWAY" : null;
    const chance = crowdGoalChance(lead);
    const scored = !!side && Math.random() < chance;
    if (scored) {
      const segStart = (seg - 1) * SEGMENT_MINUTES + 1;
      const segEnd = seg * SEGMENT_MINUTES;
      // Never "in the past" for viewers: at least 2' after the current minute.
      const from = Math.min(segEnd, Math.max(segStart, Math.ceil(upToMinute) + 2));
      const minute = from + Math.floor(Math.random() * (segEnd - from + 1));
      const teamId = side === "HOME" ? match.homeTeamId : match.awayTeamId;
      const squad = side === "HOME" ? state.homeSquad : state.awaySquad;
      const sentOff = state.result.events.filter(e => e.type === "RED_CARD" && e.minute < minute).map(e => e.scorerId);
      state.result.events.push(buildCrowdGoal(squad, teamId, minute, sentOff));
      state.result.events.sort((a, b) => a.minute - b.minute);
      if (side === "HOME") state.result.homeGoals += 1; else state.result.awayGoals += 1;
    }
    state.crowd.push({ segment: seg, home: counts.home, away: counts.away, chance, side, scored });
    state.segmentsResolved.push(seg);
    changed = true;
  }
  if (changed) {
    await prisma.match.updateMany({
      where: { id: match.id, status: "LIVE" },
      data: { liveStateJson: JSON.stringify(state) },
    });
  }
  return state;
}

/** Ends a LIVE match: resolves any pending segment and pays everything out. */
async function finalizeLiveMatch(matchId, { force = false } = {}) {
  const match = await prisma.match.findUnique({ where: { id: matchId }, include: MATCH_INCLUDE });
  if (!match || match.status !== "LIVE" || !match.liveStateJson) return null;
  if (!force && Date.now() < new Date(match.liveEndsAt).getTime()) return null;

  const state = await resolveSegments(match, JSON.parse(match.liveStateJson), MATCH_MINUTES);
  return persistFinalResult(match, {
    result: state.result,
    homeSquad: state.homeSquad,
    awaySquad: state.awaySquad,
    homeTactics: state.homeTactics,
    awayTactics: state.awayTactics,
    homeRoles: state.homeRoles,
    awayRoles: state.awayRoles,
    participants: state.participants,
  }, "LIVE");
}

/**
 * The worker's once-a-minute match tick:
 *  1. due SCHEDULED matches kick off live — or, when live broadcasts are off
 *     or the kickoff is older than a whole window (worker was down), are
 *     simulated instantly so nothing piles up;
 *  2. LIVE matches get their segments opened and, once over, finalized.
 */
async function runLiveTick() {
  const settings = await getGameSettings();
  const minutes = settings.liveMatchMinutes || 0;
  const now = Date.now();
  const out = { started: 0, instant: 0, finalized: 0 };

  const due = await prisma.match.findMany({
    where: { status: "SCHEDULED", scheduledAt: { lte: new Date(now) }, homeTeamId: { not: null }, awayTeamId: { not: null } },
    select: { id: true, scheduledAt: true },
    orderBy: { scheduledAt: "asc" },
  });
  for (const m of due) {
    try {
      const stale = now - new Date(m.scheduledAt).getTime() > minutes * 60 * 1000;
      if (minutes > 0 && !stale) {
        if (await startLiveMatch(m.id, minutes)) out.started++;
      } else {
        await simulateAndPersistMatch(m.id);
        out.instant++;
      }
    } catch (err) {
      logger.error({ err: err.message, matchId: m.id }, "[live] kickoff failed");
    }
  }

  const live = await prisma.match.findMany({ where: { status: "LIVE" }, include: MATCH_INCLUDE });
  for (const match of live) {
    try {
      if (now >= new Date(match.liveEndsAt).getTime()) {
        if (await finalizeLiveMatch(match.id)) out.finalized++;
      } else if (match.liveStateJson) {
        await resolveSegments(match, JSON.parse(match.liveStateJson), liveMinute(match, now));
      }
    } catch (err) {
      logger.error({ err: err.message, matchId: match.id }, "[live] tick failed");
    }
  }
  return out;
}

// Player names for the live feed. The kickoff snapshot only keeps what the
// simulation reads (toSimPlayer: id, level, slot position, attributes) — no
// names — so they're looked up once per match and cached here. The squads
// are fixed at kickoff, so the cache never goes stale during a broadcast.
const NAME_CACHE_MAX = 200;
const nameCache = new Map(); // matchId -> Promise<{ [userId]: player }>

function nameIndex(match, state) {
  let pending = nameCache.get(match.id);
  if (!pending) {
    const slot = {};
    for (const p of [...state.homeSquad, ...state.awaySquad]) slot[p.id] = p.position;
    pending = prisma.user.findMany({
      where: { id: { in: Object.keys(slot) } },
      select: { id: true, firstName: true, lastName: true, shirtName: true, position: true, nationality: true },
    }).then(rows => {
      const idx = {};
      for (const u of rows) idx[u.id] = { ...u, position: slot[u.id] || u.position };
      return idx;
    });
    pending.catch(() => nameCache.delete(match.id)); // retry on the next view
    if (nameCache.size >= NAME_CACHE_MAX) nameCache.delete(nameCache.keys().next().value);
    nameCache.set(match.id, pending);
  }
  return pending;
}

const squadNames = (squad, names) => squad.map(p => names[p.id]).filter(Boolean)
  .map(({ id, firstName, lastName, shirtName, position }) => ({ id, firstName, lastName, shirtName, position }));

/**
 * What a viewer may see of a LIVE match right now: the clock, the score and
 * events up to the current minute, and the crowd-power picture. Never the
 * full result.
 */
async function liveView(match, now = Date.now()) {
  const state = JSON.parse(match.liveStateJson);
  const minute = liveMinute(match, now);
  const segment = segmentOf(minute);
  const names = await nameIndex(match, state);
  const events = state.result.events
    .filter(e => e.minute <= minute)
    .map(e => ({ ...e, scorer: names[e.scorerId] || null, assistBy: names[e.assistId] || null }));
  const score = {
    home: events.filter(e => e.type === "GOAL" && e.teamId === match.homeTeamId).length,
    away: events.filter(e => e.type === "GOAL" && e.teamId === match.awayTeamId).length,
  };
  const current = CHANT_SEGMENTS.includes(segment)
    ? await chantCounts(match.id, segment, match.homeTeamId, match.awayTeamId)
    : { home: 0, away: 0 };
  const lead = Math.abs(current.home - current.away);
  return {
    minute,
    segment,
    score,
    events,
    // Who's on the pitch, for the text commentary's build-up lines.
    squads: { home: squadNames(state.homeSquad, names), away: squadNames(state.awaySquad, names) },
    crowd: {
      segment,
      canChant: CHANT_SEGMENTS.includes(segment),
      home: current.home,
      away: current.away,
      leader: current.home > current.away ? "HOME" : current.away > current.home ? "AWAY" : null,
      nextChancePct: Math.round(crowdGoalChance(lead) * 100),
      // Resolved segments, but only once the viewer's clock has reached them.
      history: state.crowd.filter(c => (c.segment - 1) * SEGMENT_MINUTES <= minute)
        .map(c => ({ segment: c.segment, home: c.home, away: c.away, chancePct: Math.round(c.chance * 100), side: c.side })),
    },
  };
}

module.exports = {
  startLiveMatch, finalizeLiveMatch, runLiveTick, liveView, liveMinute, segmentOf,
  MAX_CHANTS_PER_MATCH, CHANT_ENERGY_COST, CHANT_SEGMENTS,
};
