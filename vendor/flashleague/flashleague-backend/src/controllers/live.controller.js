// Live match endpoints: the polled broadcast state, chants and the match chat.
const prisma = require("../config/db");
const { trackFeature } = require("../services/analyticsService");
const {
  liveView, liveMinute, segmentOf, MAX_CHANTS_PER_MATCH, CHANT_ENERGY_COST, CHANT_SEGMENTS,
} = require("../services/liveMatchService");
const liveStreamHub = require("../services/liveStreamHub");

const CHAT_MAX_LEN = 200;
const CHAT_COOLDOWN_MS = 2000;
const CHAT_PAGE = 60;
const CHAT_OPEN_BEFORE_MS = 30 * 60 * 1000; // chat opens 30' before kickoff…
const CHAT_OPEN_AFTER_MS = 30 * 60 * 1000; // …and stays open 30' after the final whistle
const AUTHOR_SELECT = { id: true, firstName: true, lastName: true, level: true, nationality: true };

const MATCH_SELECT = {
  id: true, status: true, scheduledAt: true, simulatedAt: true, homeTeamId: true, awayTeamId: true,
  homeGoals: true, awayGoals: true, liveStartedAt: true, liveEndsAt: true, liveStateJson: true,
};

/** The fan's side in this match, or null for a neutral. */
function sideOf(user, match) {
  if (!user.teamId) return null;
  if (user.teamId === match.homeTeamId) return "HOME";
  if (user.teamId === match.awayTeamId) return "AWAY";
  return null;
}

function chatOpen(match, now = Date.now()) {
  if (match.status === "LIVE") return true;
  if (match.status === "SCHEDULED") return new Date(match.scheduledAt).getTime() - now <= CHAT_OPEN_BEFORE_MS;
  if (match.status === "PLAYED" && match.simulatedAt) return now - new Date(match.simulatedAt).getTime() <= CHAT_OPEN_AFTER_MS;
  return false;
}

async function chatSince(matchId, after) {
  const where = { matchId };
  const since = after ? new Date(after) : null;
  if (since && !Number.isNaN(since.getTime())) where.createdAt = { gt: since };
  const rows = await prisma.matchChatMessage.findMany({
    where, orderBy: { createdAt: "desc" }, take: CHAT_PAGE, include: { user: { select: AUTHOR_SELECT } },
  });
  return rows.reverse().map(m => ({ id: m.id, text: m.text, teamId: m.teamId, createdAt: m.createdAt, user: m.user }));
}

liveStreamHub.configure({ MATCH_SELECT, chatOpen, chatSince });

/** Full per-viewer live payload: the shared broadcast state + chat + "me". */
async function liveSnapshot(match, user, chatAfter) {
  const now = Date.now();
  const side = sideOf(user, match);
  const body = {
    ...(await liveStreamHub.sharedState(match, now)),
    chat: await chatSince(match.id, chatAfter),
    me: { side, chantsUsed: 0, chantsLeft: 0, chantEnergyCost: CHANT_ENERGY_COST, maxChants: MAX_CHANTS_PER_MATCH },
  };
  if (match.status === "LIVE" && match.liveStateJson) {
    const used = side ? await prisma.matchChant.count({ where: { matchId: match.id, userId: user.id } }) : 0;
    body.me.chantsUsed = used;
    body.me.chantsLeft = side ? Math.max(0, MAX_CHANTS_PER_MATCH - used) : 0;
  }
  return body;
}

// GET /api/matches/:id/live?chatAfter=<ISO>
// One-shot read of the live state. The stadium uses the SSE stream below and
// falls back to polling this when streaming isn't available.
async function getLive(req, res, next) {
  try {
    const match = await prisma.match.findUnique({ where: { id: req.params.id }, select: MATCH_SELECT });
    if (!match) return res.status(404).json({ error: "Meciul nu există." });
    res.json(await liveSnapshot(match, req.user, req.query.chatAfter));
  } catch (err) {
    next(err);
  }
}

// GET /api/matches/:id/live/stream — Server-Sent Events (see services/liveStreamHub.js).
// Starts with a "snapshot" event (same body as GET /live), then pushes
// "state" / "chat" events as the match unfolds and "end" when it's over.
async function streamLive(req, res, next) {
  try {
    const match = await prisma.match.findUnique({ where: { id: req.params.id }, select: MATCH_SELECT });
    if (!match) return res.status(404).json({ error: "Meciul nu există." });
    const snapshot = await liveSnapshot(match, req.user, null);
    liveStreamHub.subscribe(req, res, { matchId: match.id, user: req.user, snapshot });
  } catch (err) {
    if (res.headersSent) { res.end(); return; }
    next(err);
  }
}

// POST /api/matches/:id/chant — costs a little energy, max 3 per match,
// only during segments 1-2 (they decide the crowd power of the next segment).
async function chant(req, res, next) {
  try {
    const user = req.user;
    const match = await prisma.match.findUnique({ where: { id: req.params.id }, select: MATCH_SELECT });
    if (!match) return res.status(404).json({ error: "Meciul nu există." });
    if (match.status !== "LIVE") return res.status(409).json({ error: "Poți scanda doar în timpul meciului live." });
    const side = sideOf(user, match);
    if (!side) return res.status(403).json({ error: "Doar suporterii celor două echipe pot scanda." });

    const segment = segmentOf(liveMinute(match));
    if (!CHANT_SEGMENTS.includes(segment)) {
      return res.status(409).json({ error: "Ultimul sfert — scandările nu mai pot schimba meciul." });
    }

    const used = await prisma.matchChant.count({ where: { matchId: match.id, userId: user.id } });
    if (used >= MAX_CHANTS_PER_MATCH) return res.status(409).json({ error: `Ai folosit toate cele ${MAX_CHANTS_PER_MATCH} scandări.` });

    try {
      await prisma.$transaction(async (tx) => {
        const paid = await tx.user.updateMany({
          where: { id: user.id, energy: { gte: CHANT_ENERGY_COST } },
          data: { energy: { decrement: CHANT_ENERGY_COST } },
        });
        if (paid.count === 0) throw Object.assign(new Error(`Ai nevoie de ${CHANT_ENERGY_COST} energie pentru o scandare.`), { status: 409 });
        // The (match, user, slot) unique index caps chants even under concurrent taps.
        await tx.matchChant.create({ data: { matchId: match.id, userId: user.id, teamId: user.teamId, segment, slot: used + 1 } });
      });
    } catch (err) {
      if (err.code === "P2002") return res.status(409).json({ error: "Scandarea ta a fost deja înregistrată — încearcă din nou." });
      if (err.status) return res.status(err.status).json({ error: err.message });
      throw err;
    }

    trackFeature("CHANT");
    liveStreamHub.poke(match.id);
    const { crowd } = await liveView(match);
    res.status(201).json({ ok: true, segment, chantsLeft: MAX_CHANTS_PER_MATCH - used - 1, crowd });
  } catch (err) {
    next(err);
  }
}

// POST /api/matches/:id/chat   { text }
async function sendChat(req, res, next) {
  try {
    const user = req.user;
    const text = String(req.body?.text || "").replace(/\s+/g, " ").trim();
    if (!text) return res.status(400).json({ error: "Mesajul este gol." });
    if (text.length > CHAT_MAX_LEN) return res.status(400).json({ error: `Maximum ${CHAT_MAX_LEN} de caractere.` });

    const match = await prisma.match.findUnique({ where: { id: req.params.id }, select: MATCH_SELECT });
    if (!match) return res.status(404).json({ error: "Meciul nu există." });
    if (!chatOpen(match)) return res.status(409).json({ error: "Chatul meciului este închis acum." });
    if (!sideOf(user, match)) return res.status(403).json({ error: "Doar suporterii celor două echipe pot scrie în chat." });

    const last = await prisma.matchChatMessage.findFirst({
      where: { matchId: match.id, userId: user.id }, orderBy: { createdAt: "desc" }, select: { createdAt: true },
    });
    if (last && Date.now() - new Date(last.createdAt).getTime() < CHAT_COOLDOWN_MS) {
      return res.status(429).json({ error: "Prea repede — așteaptă o clipă." });
    }

    const msg = await prisma.matchChatMessage.create({
      data: { matchId: match.id, userId: user.id, teamId: user.teamId, text },
      include: { user: { select: AUTHOR_SELECT } },
    });
    trackFeature("MATCH_CHAT");
    liveStreamHub.poke(match.id);
    res.status(201).json({ message: { id: msg.id, text: msg.text, teamId: msg.teamId, createdAt: msg.createdAt, user: msg.user } });
  } catch (err) {
    next(err);
  }
}

module.exports = { getLive, streamLive, chant, sendChat };
