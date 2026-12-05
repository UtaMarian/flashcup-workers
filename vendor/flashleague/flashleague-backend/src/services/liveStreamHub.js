// Server-Sent Events fan-out for live matches.
//
// Before: every spectator polled GET /matches/:id/live every 4s, so N viewers
// meant N full state reads every 4s. Now each API instance keeps one channel
// per watched match; the channel reads the match once per TICK_MS, whatever
// the audience size, and pushes only what changed:
//
//   event: state   the shared broadcast state (status, clock bounds, score,
//                  revealed events, crowd power) — sent when it changes
//   event: chat    new match-chat messages
//   event: end     the match is over and its chat closed; the client stops
//
// The per-viewer part (side, chants left) is sent once in the snapshot when
// the stream opens and kept up to date by the client from its own chant
// responses. The worker and the API are separate processes, so changes made
// by the worker (kickoff, segment resolution, final whistle) are picked up by
// the tick; changes made through this instance (chat, chants) poke the channel
// for an immediate push.
const prisma = require("../config/db");
const logger = require("../config/logger");
const { liveView } = require("./liveMatchService");

const TICK_MS = 2000;
const HEARTBEAT_MS = 20 * 1000;
const MAX_STREAMS_PER_USER = 5;

/** matchId -> { clients: Set<res>, timer, running, lastKey, chatCursor, lastBeat } */
const channels = new Map();
/** userId -> open stream count */
const streamsPerUser = new Map();

let deps = null; // { MATCH_SELECT, chatOpen, chatSince } — injected by live.controller

function configure(d) {
  deps = d;
}

function write(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** Shared (viewer-independent) part of the live payload. */
async function sharedState(match, now = Date.now()) {
  const body = {
    status: match.status,
    serverNow: new Date(now).toISOString(),
    scheduledAt: match.scheduledAt,
    liveStartedAt: match.liveStartedAt,
    liveEndsAt: match.liveEndsAt,
    chatOpen: deps.chatOpen(match, now),
  };
  if (match.status === "LIVE" && match.liveStateJson) Object.assign(body, await liveView(match, now));
  else if (match.status === "PLAYED") body.score = { home: match.homeGoals, away: match.awayGoals };
  return body;
}

// The clock fields change on every tick; the client runs its own clock, so
// they don't count as a change worth pushing.
function stateKey(body) {
  const { serverNow, minute, ...rest } = body;
  return JSON.stringify(rest);
}

function broadcast(ch, event, data) {
  for (const res of ch.clients) {
    try { write(res, event, data); } catch { /* socket gone — 'close' cleans up */ }
  }
}

async function tick(matchId) {
  const ch = channels.get(matchId);
  if (!ch || ch.running) return;
  ch.running = true;
  try {
    const match = await prisma.match.findUnique({ where: { id: matchId }, select: deps.MATCH_SELECT });
    if (!match) return closeChannel(matchId, "end", { reason: "NOT_FOUND" });

    const now = Date.now();
    const state = await sharedState(match, now);
    const key = stateKey(state);
    if (key !== ch.lastKey) {
      ch.lastKey = key;
      ch.lastBeat = now;
      broadcast(ch, "state", state);
    }

    const chat = await deps.chatSince(matchId, ch.chatCursor);
    if (chat.length) {
      ch.chatCursor = chat[chat.length - 1].createdAt;
      ch.lastBeat = now;
      broadcast(ch, "chat", chat);
    }

    if (match.status === "PLAYED" && !state.chatOpen) return closeChannel(matchId, "end", { reason: "FINISHED" });

    if (now - ch.lastBeat >= HEARTBEAT_MS) {
      ch.lastBeat = now;
      // A comment line keeps proxies from timing out the idle connection;
      // the clock resync rides along for clients that care.
      for (const res of ch.clients) {
        try { res.write(`: ping ${new Date(now).toISOString()}\n\n`); } catch { /* ignore */ }
      }
    }
  } catch (err) {
    logger.warn({ err, matchId }, "[live-stream] tick eșuat");
  } finally {
    const still = channels.get(matchId);
    if (still) still.running = false;
  }
}

function closeChannel(matchId, event, data) {
  const ch = channels.get(matchId);
  if (!ch) return;
  channels.delete(matchId);
  clearInterval(ch.timer);
  for (const res of ch.clients) {
    try { if (event) write(res, event, data); res.end(); } catch { /* ignore */ }
  }
}

/**
 * Opens an SSE stream for `user` on `matchId`. `snapshot` is the full
 * per-viewer payload (same shape as GET /matches/:id/live) sent first.
 * Returns false (and answers 429) when the user already has too many streams.
 */
function subscribe(req, res, { matchId, user, snapshot }) {
  const open = streamsPerUser.get(user.id) || 0;
  if (open >= MAX_STREAMS_PER_USER) {
    res.status(429).json({ error: "Prea multe transmisiuni deschise simultan.", code: "RATE_LIMITED" });
    return false;
  }
  streamsPerUser.set(user.id, open + 1);

  res.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    // no-transform also keeps the compression middleware from buffering the stream.
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no", // nginx: don't buffer
  });
  res.flushHeaders?.();
  res.write("retry: 3000\n\n");
  write(res, "snapshot", snapshot);

  let ch = channels.get(matchId);
  if (!ch) {
    const lastChat = snapshot.chat?.length ? snapshot.chat[snapshot.chat.length - 1].createdAt : new Date().toISOString();
    // The snapshot already carries the current state — don't echo it on the first tick.
    const { chat, me, ...shared } = snapshot;
    ch = { clients: new Set(), timer: null, running: false, lastKey: stateKey(shared), chatCursor: lastChat, lastBeat: Date.now() };
    ch.timer = setInterval(() => tick(matchId), TICK_MS);
    ch.timer.unref?.();
    channels.set(matchId, ch);
  }
  ch.clients.add(res);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    const n = (streamsPerUser.get(user.id) || 1) - 1;
    if (n > 0) streamsPerUser.set(user.id, n); else streamsPerUser.delete(user.id);
    const c = channels.get(matchId);
    if (!c) return;
    c.clients.delete(res);
    if (!c.clients.size) {
      clearInterval(c.timer);
      channels.delete(matchId);
    }
  };
  req.on("close", cleanup);
  res.on("close", cleanup);
  return true;
}

/** Pushes changes for `matchId` right away (after a chat message or a chant on this instance). */
function poke(matchId) {
  if (channels.has(matchId)) tick(matchId);
}

function stats() {
  let clients = 0;
  for (const ch of channels.values()) clients += ch.clients.size;
  return { channels: channels.size, clients };
}

module.exports = { configure, subscribe, poke, stats, sharedState };
