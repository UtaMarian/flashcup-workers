// Weekly "invite your friends" nudge: once a week, every recently active
// player gets a notification (in-app inbox + Web Push) that opens the Invite
// tab with the share buttons (/friends?tab=invite).
//
// Run by the worker (flashcup-workers, inviteReminderJob) on Sunday evening.
// Idempotent per ISO week: the tag carries the week, and a player who already
// has this week's notification is skipped, so a re-run or a second worker
// never sends it twice.
//
// The tag is `invite-weekly:<YYYY-Www>:<variant>:<tokens>:<cash>`: the inbox
// shows the notification in the player's language from it (the server doesn't
// know that language; Web Push shows the Romanian text stored here).
const prisma = require("../config/db");
const logger = require("../config/logger");
const { sendToUsers } = require("./pushService");
const { REWARD_TOKENS, REWARD_CASH } = require("../utils/referrals");

const TAG_PREFIX = "invite-weekly";
const ACTIVE_WITHIN_DAYS = 30;
const BATCH = 200;
const URL = "/friends?tab=invite";

const fmt = (n) => Number(n).toLocaleString("ro-RO");

// Rotated week by week so the nudge doesn't read the same every Sunday.
const VARIANTS = [
  {
    title: "Adu-ți prietenii în Flash Cup 🎁",
    body: ({ n, c }) => `Pentru fiecare prieten care intră prin linkul tău și își confirmă emailul primești ${n} tokens și ${c} cash. Trimite invitația acum!`,
  },
  {
    title: "Echipa ta are nevoie de întăriri ⚽",
    body: ({ n, c }) => `Invită-ți prietenii pe WhatsApp, Instagram sau Discord. Primești ${n} tokens și ${c} cash pentru fiecare prieten confirmat.`,
  },
  {
    title: "Fotbalul e mai bun cu prietenii 🏆",
    body: ({ n, c }) => `Trimite-le linkul tău de invitație: ei își fac fotbalistul gratuit, tu primești ${n} tokens și ${c} cash.`,
  },
];

/** ISO-8601 week of `d`, e.g. { key: "2026-W49", n: 49 }. */
function isoWeek(d = new Date()) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const year = t.getUTCFullYear();
  const n = Math.ceil(((t - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return { key: `${year}-W${String(n).padStart(2, "0")}`, n };
}

/** Sends this week's invite nudge to every active player who hasn't had it yet. */
async function sendWeeklyInviteReminder(now = new Date()) {
  const week = isoWeek(now);
  const variant = week.n % VARIANTS.length;
  const tag = `${TAG_PREFIX}:${week.key}:${variant}:${REWARD_TOKENS}:${REWARD_CASH}`;
  const tagPrefix = `${TAG_PREFIX}:${week.key}:`;

  const already = await prisma.notification.findMany({
    where: { tag: { startsWith: tagPrefix } },
    select: { userId: true },
  });
  const done = new Set(already.map((r) => r.userId));

  const users = await prisma.user.findMany({
    where: {
      isBot: false,
      status: "ACTIVE",
      lastLoginAt: { gte: new Date(now.getTime() - ACTIVE_WITHIN_DAYS * 86400000) },
    },
    select: { id: true },
  });
  const ids = users.map((u) => u.id).filter((id) => !done.has(id));

  const v = VARIANTS[variant];
  const payload = { title: v.title, body: v.body({ n: REWARD_TOKENS, c: fmt(REWARD_CASH) }), url: URL, tag };
  let sent = 0;
  for (let i = 0; i < ids.length; i += BATCH) {
    const out = await sendToUsers(ids.slice(i, i + BATCH), payload, { ttl: 24 * 3600 });
    sent += out.sent;
  }
  logger.info({ week: week.key, recipients: ids.length, pushed: sent }, "[invitații] Notificarea săptămânală trimisă");
  return { week: week.key, recipients: ids.length, pushed: sent };
}

module.exports = { sendWeeklyInviteReminder, isoWeek, TAG_PREFIX };
