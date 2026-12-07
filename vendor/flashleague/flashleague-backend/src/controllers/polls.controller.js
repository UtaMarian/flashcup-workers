// General polls: an admin asks every player one question (Admin → Sondaje),
// the poll shows on every dashboard feed regardless of team, and each player
// votes once (GlobalPollVote @@unique([pollId, userId])) — no changing it.
// Players see the results only after voting or once the poll closed, so the
// running count doesn't sway them; the admin sees them all the time.
const prisma = require("../config/db");

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;
const RECENT_CLOSED_MS = 3 * 86400000; // a closed poll stays on the feed 3 days, with results
const FEED_LIMIT = 5;

const OPTIONS = { orderBy: { position: "asc" }, select: { id: true, text: true, position: true } };
const AUTHOR = { select: { id: true, firstName: true, lastName: true } };

const isClosed = (p, now = new Date()) => !!p.closesAt && p.closesAt <= now;

/** Vote counts per option for the given polls: Map<pollId, Map<optionId, n>>. */
async function countVotes(pollIds) {
  const out = new Map();
  if (!pollIds.length) return out;
  const rows = await prisma.globalPollVote.groupBy({
    by: ["pollId", "optionId"],
    where: { pollId: { in: pollIds } },
    _count: { _all: true },
  });
  for (const r of rows) {
    if (!out.has(r.pollId)) out.set(r.pollId, new Map());
    out.get(r.pollId).set(r.optionId, r._count._all);
  }
  return out;
}

/**
 * Public shape. `reveal` decides whether the counts go out: always for the
 * admin, for a player only after voting or once the poll closed.
 */
function view(p, counts, myOptionId, { admin = false } = {}) {
  const closed = isClosed(p);
  const byOption = counts.get(p.id) || new Map();
  const total = [...byOption.values()].reduce((s, n) => s + n, 0);
  const reveal = admin || closed || !!myOptionId;
  return {
    id: p.id,
    question: p.question,
    description: p.description || null,
    active: p.active,
    closesAt: p.closesAt,
    closed,
    createdAt: p.createdAt,
    totalVotes: total,
    myOptionId: myOptionId || null,
    showResults: reveal,
    options: p.options.map((o) => ({
      id: o.id,
      text: o.text,
      votes: reveal ? byOption.get(o.id) || 0 : null,
    })),
    ...(admin ? { author: p.author ? { id: p.author.id, firstName: p.author.firstName, lastName: p.author.lastName } : null } : {}),
  };
}

// GET /api/polls — any player. Open polls plus the ones closed in the last 3 days.
async function listForPlayer(req, res, next) {
  try {
    const now = new Date();
    const polls = await prisma.globalPoll.findMany({
      where: {
        active: true,
        OR: [{ closesAt: null }, { closesAt: { gt: new Date(now.getTime() - RECENT_CLOSED_MS) } }],
      },
      orderBy: { createdAt: "desc" },
      take: FEED_LIMIT,
      include: { options: OPTIONS },
    });
    const ids = polls.map((p) => p.id);
    const [counts, mine] = await Promise.all([
      countVotes(ids),
      prisma.globalPollVote.findMany({ where: { userId: req.user.id, pollId: { in: ids } }, select: { pollId: true, optionId: true } }),
    ]);
    const myVote = new Map(mine.map((v) => [v.pollId, v.optionId]));
    // Open polls the player hasn't answered first, then the rest, newest first.
    const views = polls.map((p) => view(p, counts, myVote.get(p.id)));
    views.sort((a, b) => Number(!!a.myOptionId || a.closed) - Number(!!b.myOptionId || b.closed));
    res.json({ polls: views });
  } catch (err) {
    next(err);
  }
}

// POST /api/polls/:id/vote — { optionId }. Once per player.
async function vote(req, res, next) {
  try {
    const optionId = String(req.body?.optionId || "");
    const poll = await prisma.globalPoll.findUnique({ where: { id: req.params.id }, include: { options: OPTIONS } });
    if (!poll || !poll.active) return res.status(404).json({ error: "Sondajul nu mai e disponibil." });
    if (isClosed(poll)) return res.status(409).json({ error: "Sondajul s-a închis." });
    if (!poll.options.some((o) => o.id === optionId)) return res.status(400).json({ error: "Opțiune invalidă." });

    try {
      await prisma.globalPollVote.create({ data: { pollId: poll.id, optionId, userId: req.user.id } });
    } catch (e) {
      if (e.code !== "P2002") throw e;
      // Already voted (double tap, second tab): answer with the poll as it stands.
      const counts = await countVotes([poll.id]);
      const mine = await prisma.globalPollVote.findUnique({ where: { pollId_userId: { pollId: poll.id, userId: req.user.id } } });
      return res.status(409).json({ error: "Ai votat deja în acest sondaj.", poll: view(poll, counts, mine?.optionId) });
    }
    const counts = await countVotes([poll.id]);
    res.status(201).json({ poll: view(poll, counts, optionId) });
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------- admin

// GET /api/polls/all — ADMIN. Every poll with full results.
async function listAll(req, res, next) {
  try {
    const polls = await prisma.globalPoll.findMany({
      orderBy: { createdAt: "desc" },
      include: { options: OPTIONS, author: AUTHOR },
    });
    const counts = await countVotes(polls.map((p) => p.id));
    res.json({ polls: polls.map((p) => view(p, counts, null, { admin: true })) });
  } catch (err) {
    next(err);
  }
}

function parseCloses(v) {
  if (v === null || v === "" || v === undefined) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

// POST /api/polls — ADMIN. { question, description?, options: string[], closesAt? }
async function create(req, res, next) {
  try {
    const { question, description, options, closesAt } = req.body || {};
    const q = String(question || "").trim();
    if (q.length < 3) return res.status(400).json({ error: "Întrebarea trebuie să aibă cel puțin 3 caractere." });
    const opts = (Array.isArray(options) ? options : []).map((o) => String(o || "").trim().slice(0, 120)).filter(Boolean);
    const unique = [...new Set(opts.map((o) => o.toLowerCase()))];
    if (opts.length < MIN_OPTIONS || opts.length > MAX_OPTIONS) {
      return res.status(400).json({ error: `Sondajul are nevoie de ${MIN_OPTIONS}–${MAX_OPTIONS} variante de răspuns.` });
    }
    if (unique.length !== opts.length) return res.status(400).json({ error: "Variantele de răspuns trebuie să fie diferite." });
    const closes = parseCloses(closesAt);
    if (closes === undefined) return res.status(400).json({ error: "Data de închidere nu e validă." });
    if (closes && closes <= new Date()) return res.status(400).json({ error: "Data de închidere trebuie să fie în viitor." });

    const poll = await prisma.globalPoll.create({
      data: {
        authorId: req.user.id,
        question: q.slice(0, 200),
        description: description ? String(description).trim().slice(0, 500) || null : null,
        closesAt: closes,
        options: { create: opts.map((text, position) => ({ text, position })) },
      },
      include: { options: OPTIONS, author: AUTHOR },
    });
    res.status(201).json({ poll: view(poll, new Map(), null, { admin: true }) });
  } catch (err) {
    next(err);
  }
}

// PATCH /api/polls/:id — ADMIN. { active?, closesAt? (null reopens), closeNow? }
// The question and options can't change once created: votes were cast on them.
async function update(req, res, next) {
  try {
    const existing = await prisma.globalPoll.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: "Sondaj inexistent." });
    const { active, closesAt, closeNow } = req.body || {};
    const data = {};
    if (active !== undefined) data.active = !!active;
    if (closeNow) data.closesAt = new Date();
    else if (closesAt !== undefined) {
      const closes = parseCloses(closesAt);
      if (closes === undefined) return res.status(400).json({ error: "Data de închidere nu e validă." });
      data.closesAt = closes;
    }
    const poll = await prisma.globalPoll.update({ where: { id: existing.id }, data, include: { options: OPTIONS, author: AUTHOR } });
    const counts = await countVotes([poll.id]);
    res.json({ poll: view(poll, counts, null, { admin: true }) });
  } catch (err) {
    next(err);
  }
}

// DELETE /api/polls/:id — ADMIN. Removes the poll with its options and votes.
async function remove(req, res, next) {
  try {
    const existing = await prisma.globalPoll.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: "Sondaj inexistent." });
    await prisma.globalPoll.delete({ where: { id: existing.id } });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
}

module.exports = { listForPlayer, vote, listAll, create, update, remove, MIN_OPTIONS, MAX_OPTIONS };
