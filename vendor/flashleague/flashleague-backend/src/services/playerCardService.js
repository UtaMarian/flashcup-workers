// Player card — the public "trading card" of a player. No photo: the visual
// identity is the back of the club shirt (club colours + shirtName + number).
//
//   OVR    — 40..99 from the six trained attributes (each up to 1000).
//   Frame  — by level: BRONZE 1 · SILVER 25 · GOLD 50 · PLATINUM 75 · RUBY 100
//            · SAPPHIRE 115 · DIAMOND 125 · ELITE 140 · LEGEND 150 (FRAME_TIERS).
//   Rating — 6.0..10.0 per match (MatchPlayerRating, stored ×10), written
//            once at the final whistle by computeMatchRatings().
const prisma = require("../config/db");
const { parseTraits } = require("../utils/traits");

const ATTR_MAX = 1000;
const DEF_POSITIONS = new Set(["GK", "DC", "LB", "RB"]);
const SHIRT_NAME_RE = /^[\p{L}][\p{L} .'-]{0,11}$/u;

function ovrOf(u) {
  const attrs = [u.attrSpeed, u.attrTechnique, u.attrPassing, u.attrPhysical, u.attrDefense, u.attrAttack];
  const avg = attrs.reduce((s, a) => s + (a || 0), 0) / attrs.length;
  return Math.max(40, Math.min(99, Math.round(40 + (avg / ATTR_MAX) * 59)));
}

/** Card frame by level, highest first. MAX_LEVEL is 150 (utils/xp.js). */
const FRAME_TIERS = [
  [150, "LEGEND"],
  [140, "ELITE"],
  [125, "DIAMOND"],
  [115, "SAPPHIRE"],
  [100, "RUBY"],
  [75, "PLATINUM"],
  [50, "GOLD"],
  [25, "SILVER"],
  [1, "BRONZE"],
];

function frameOf(level) {
  return (FRAME_TIERS.find(([min]) => level >= min) || FRAME_TIERS[FRAME_TIERS.length - 1])[1];
}

/** Highest-tier specialisation the player picked (or null). */
function topTraitOf(traitsJson) {
  const t = parseTraits(traitsJson);
  const tiers = Object.keys(t).map(Number).sort((a, b) => b - a);
  return tiers.length ? t[String(tiers[0])] : null;
}

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

/**
 * Ratings for every fielded player of a finished match, ×10 (60..100).
 * Same model the Match Day replay used to compute in the browser
 * (frontend lib/matchRatings.js), now authoritative on the server and
 * clamped to 6.0–10.0:
 *   6.2 base · win +0.4 / loss −0.3 · goal +1.1 · assist +0.7 · shot +0.15
 *   chance created +0.3 / wasted −0.1 · card −0.5 · red −1.5 · penalty miss −0.8
 *   defenders: clean sheet +0.7, else −0.2 (GK −0.3) per goal conceded after
 *   the first · GK +0.12 per shot faced · ±0.3 deterministic per match+player.
 * `homeSquad` / `awaySquad` are the sim squads (id + played position).
 */
function computeMatchRatings(match, result, homeSquad, awaySquad) {
  const events = result.events || [];
  const DEFENSIVE = new Set([...DEF_POSITIONS, "DMC"]);
  const sides = [
    { teamId: match.homeTeamId, oppId: match.awayTeamId, squad: homeSquad || [], gf: result.homeGoals, ga: result.awayGoals },
    { teamId: match.awayTeamId, oppId: match.homeTeamId, squad: awaySquad || [], gf: result.awayGoals, ga: result.homeGoals },
  ];
  const rows = [];
  for (const side of sides) {
    const res = side.gf > side.ga ? 0.4 : side.gf < side.ga ? -0.3 : 0;
    const shotsFaced = events.filter(e => e.teamId === side.oppId && ["SHOT", "CHANCE", "PENALTY_MISS"].includes(e.type)).length;
    for (const p of side.squad) {
      if (!p || !p.id) continue;
      let score = 6.2 + res;
      let goals = 0, assists = 0;
      for (const e of events) {
        if (e.teamId !== side.teamId) continue;
        const main = e.scorerId === p.id;
        const second = e.assistId === p.id;
        if (!main && !second) continue;
        switch (e.type) {
          case "GOAL": if (main) { score += 1.1; goals++; } else { score += 0.7; assists++; } break;
          case "SHOT": if (main) score += 0.15; break;
          case "CHANCE": score += main ? -0.1 : 0.3; break;
          case "CORNER": if (main) score += 0.05; break;
          case "CARD": if (main) score -= 0.5; break;
          case "RED_CARD": if (main) score -= 1.5; break;
          case "PENALTY_MISS": score += main ? -0.8 : 0.3; break;
          default: break;
        }
      }
      if (DEFENSIVE.has(p.position)) {
        if (side.ga === 0) score += 0.7;
        else score -= Math.max(0, side.ga - 1) * (p.position === "GK" ? 0.3 : 0.2);
      }
      if (p.position === "GK") score += shotsFaced * 0.12;
      score += ((hashStr(match.id + p.id) % 61) - 30) / 100;
      rows.push({
        matchId: match.id,
        userId: p.id,
        teamId: side.teamId,
        position: p.position || null,
        rating: Math.round(Math.max(6, Math.min(10, score)) * 10),
        goals,
        assists,
      });
    }
  }
  return rows;
}

/** Card payload for one player (public). */
async function getCard(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, firstName: true, lastName: true, position: true, nationality: true, level: true,
      shirtNumber: true, shirtName: true, traitsJson: true, isBot: true,
      attrSpeed: true, attrTechnique: true, attrPassing: true, attrPhysical: true, attrDefense: true, attrAttack: true,
      team: { select: { id: true, name: true, colorHex: true, colorHex2: true, logoUrl: true } },
    },
  });
  if (!user) return null;

  const season = await prisma.season.findFirst({ where: { status: { in: ["ACTIVE", "OFF_SEASON"] } }, select: { startedAt: true } });
  const [recent, seasonAgg] = await Promise.all([
    prisma.matchPlayerRating.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { rating: true, matchId: true, createdAt: true, goals: true, assists: true },
    }),
    prisma.matchPlayerRating.aggregate({
      where: { userId, ...(season ? { createdAt: { gte: season.startedAt } } : {}) },
      _avg: { rating: true },
      _max: { rating: true },
      _count: true,
    }),
  ]);

  return {
    playerId: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
    position: user.position,
    nationality: user.nationality,
    level: user.level,
    ovr: ovrOf(user),
    frame: frameOf(user.level),
    shirtNumber: user.shirtNumber,
    shirtName: (user.shirtName || user.lastName || "").toUpperCase(),
    customShirtName: !!user.shirtName,
    topTrait: topTraitOf(user.traitsJson),
    team: user.team,
    // Oldest → newest, so the strip reads left to right.
    form: recent.reverse().map(r => ({ rating: r.rating / 10, matchId: r.matchId, goals: r.goals, assists: r.assists, at: r.createdAt })),
    season: {
      apps: seasonAgg._count,
      avg: seasonAgg._avg.rating != null ? Math.round(seasonAgg._avg.rating) / 10 : null,
      best: seasonAgg._max.rating != null ? seasonAgg._max.rating / 10 : null,
    },
  };
}

/** Numbers already worn at a club (excluding `exceptUserId`). */
async function takenNumbers(teamId, exceptUserId) {
  if (!teamId) return [];
  const rows = await prisma.user.findMany({
    where: { teamId, shirtNumber: { not: null }, id: { not: exceptUserId } },
    select: { shirtNumber: true },
  });
  return rows.map(r => r.shirtNumber).sort((a, b) => a - b);
}

/** Validates + saves { shirtNumber?, shirtName? } for the caller. */
async function updateCard(user, body) {
  const data = {};
  if (body.shirtNumber !== undefined) {
    if (body.shirtNumber === null || body.shirtNumber === "") data.shirtNumber = null;
    else {
      const n = Number(body.shirtNumber);
      if (!Number.isInteger(n) || n < 1 || n > 99) throw Object.assign(new Error("Numărul trebuie să fie între 1 și 99."), { status: 400 });
      if (!user.teamId) throw Object.assign(new Error("Alege o echipă înainte de a-ți alege numărul."), { status: 409 });
      data.shirtNumber = n;
    }
  }
  if (body.shirtName !== undefined) {
    const raw = typeof body.shirtName === "string" ? body.shirtName.trim().replace(/\s+/g, " ") : "";
    if (!raw) data.shirtName = null;
    else if (!SHIRT_NAME_RE.test(raw)) {
      throw Object.assign(new Error("Numele de pe tricou: 1–12 litere (spațiu, punct, apostrof sau cratimă permise)."), { status: 400 });
    } else data.shirtName = raw;
  }
  if (!Object.keys(data).length) throw Object.assign(new Error("Nimic de actualizat."), { status: 400 });

  try {
    await prisma.user.update({ where: { id: user.id }, data });
  } catch (err) {
    if (err.code === "P2002") {
      const taken = await takenNumbers(user.teamId, user.id);
      const free = Array.from({ length: 99 }, (_, i) => i + 1).filter(n => !taken.includes(n));
      const near = free.sort((a, b) => Math.abs(a - data.shirtNumber) - Math.abs(b - data.shirtNumber)).slice(0, 4);
      throw Object.assign(new Error(`Numărul ${data.shirtNumber} e deja purtat în echipă. Libere: ${near.join(", ")}.`), { status: 409, suggestions: near });
    }
    throw err;
  }
  return getCard(user.id);
}

module.exports = { ovrOf, frameOf, computeMatchRatings, getCard, updateCard, takenNumbers };
