// Public, read-only data for the login page showcase.
const prisma = require("../config/db");
const { liveMinute } = require("../services/liveMatchService");
const { getOrSet } = require("../utils/cache");

const SHOWCASE_TZ = "Europe/Bucharest";
const SHOWCASE_COUNT = 3;
const SHOWCASE_TTL_MS = 30 * 1000;

/** UTC bounds of "today" in SHOWCASE_TZ. */
function todayBounds(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: SHOWCASE_TZ, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map(p => [p.type, p.value]));
  // Zone offset right now (local wall time − UTC), in ms.
  const wallAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  const offset = wallAsUtc - Math.floor(now.getTime() / 60000) * 60000;
  const start = Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offset;
  return { start: new Date(start), end: new Date(start + 24 * 3600 * 1000) };
}

/** Score of a LIVE match from the events already reached — never leaks the result early. */
function liveScore(match, now) {
  try {
    const minute = liveMinute(match, now);
    const goals = JSON.parse(match.liveStateJson).result.events
      .filter(e => e.type === "GOAL" && e.minute <= minute);
    return {
      minute: Math.floor(minute),
      home: goals.filter(e => e.teamId === match.homeTeamId).length,
      away: goals.filter(e => e.teamId === match.awayTeamId).length,
    };
  } catch {
    return { minute: null, home: 0, away: 0 };
  }
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const TEAM_SELECT = { select: { id: true, name: true, colorHex: true, logoUrl: true } };

async function pickTodayMatches() {
  const { start, end } = todayBounds();
  const matches = await prisma.match.findMany({
    where: {
      scheduledAt: { gte: start, lt: end },
      status: { in: ["SCHEDULED", "LIVE", "PLAYED"] },
      homeTeamId: { not: null },
      awayTeamId: { not: null },
    },
    select: {
      id: true, scheduledAt: true, status: true, homeGoals: true, awayGoals: true, penaltyScore: true,
      homeTeamId: true, awayTeamId: true, liveStartedAt: true, liveEndsAt: true, liveStateJson: true,
      homeTeam: TEAM_SELECT, awayTeam: TEAM_SELECT,
      league: { select: { name: true, flag: true, type: true } },
    },
  });
  const live = shuffle(matches.filter(m => m.status === "LIVE"));
  const rest = shuffle(matches.filter(m => m.status !== "LIVE"));
  return [...live, ...rest].slice(0, SHOWCASE_COUNT)
    .sort((a, b) => (b.status === "LIVE") - (a.status === "LIVE") || a.scheduledAt - b.scheduledAt);
}

// GET /api/matches/today — up to 3 random matches of the current day
// (Europe/Bucharest), live ones first: teams, kickoff, status, score.
async function getTodayShowcase(req, res, next) {
  try {
    // Cache the pick, not the live score: the minute keeps moving.
    const picked = await getOrSet("showcase:today-matches", SHOWCASE_TTL_MS, pickTodayMatches);
    const now = Date.now();
    const matches = picked.map(m => {
      const base = {
        id: m.id, scheduledAt: m.scheduledAt, status: m.status,
        league: m.league, homeTeam: m.homeTeam, awayTeam: m.awayTeam,
      };
      if (m.status === "PLAYED") {
        return { ...base, score: { home: m.homeGoals, away: m.awayGoals }, penaltyScore: m.penaltyScore };
      }
      if (m.status === "LIVE" && m.liveStateJson) {
        const s = liveScore(m, now);
        return { ...base, minute: s.minute, score: { home: s.home, away: s.away } };
      }
      return base;
    });
    res.json({ matches });
  } catch (err) {
    next(err);
  }
}

module.exports = { getTodayShowcase, todayBounds };
