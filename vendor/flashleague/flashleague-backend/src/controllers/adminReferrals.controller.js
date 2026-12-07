// Admin → Invitații: how many players came in through invites, who brought
// them (and earned the rewards), and the weekly invite nudge.
const prisma = require("../config/db");
const { sendWeeklyInviteReminder, TAG_PREFIX } = require("../services/inviteReminderService");

const DAY_MS = 86400000;
const DAYS = 30;
const USER_BRIEF = {
  select: {
    id: true, firstName: true, lastName: true, email: true, avatarUrl: true, isBot: true,
    referralCode: true, lastLoginAt: true, emailVerifiedAt: true, team: { select: { id: true, name: true } },
  },
};

const dayKey = (d) => new Date(d).toLocaleDateString("sv-SE"); // YYYY-MM-DD in the game time zone
const fullName = (u) => `${u?.firstName || ""} ${u?.lastName || ""}`.trim();

// GET /api/admin/referrals
async function getReferralStats(req, res, next) {
  try {
    const now = new Date();
    const since7 = new Date(now.getTime() - 7 * DAY_MS);
    const since14 = new Date(now.getTime() - 14 * DAY_MS);
    const sinceDays = new Date(now.getTime() - DAYS * DAY_MS);

    const [rows, players, lastNudge] = await Promise.all([
      prisma.referral.findMany({
        orderBy: { createdAt: "desc" },
        include: { referrer: USER_BRIEF, referred: USER_BRIEF },
      }),
      prisma.user.count({ where: { isBot: false, status: "ACTIVE" } }),
      prisma.notification.findFirst({ where: { tag: { startsWith: `${TAG_PREFIX}:` } }, orderBy: { createdAt: "desc" }, select: { tag: true, createdAt: true } }),
    ]);

    const confirmed = rows.filter((r) => r.status === "COMPLETED");
    const active7 = rows.filter((r) => r.referred?.lastLoginAt && new Date(r.referred.lastLoginAt) >= since7);
    const last7 = rows.filter((r) => r.createdAt >= since7).length;
    const prev7 = rows.filter((r) => r.createdAt >= since14 && r.createdAt < since7).length;

    // Daily sign-ups and confirmations, last DAYS days.
    const daily = [];
    const byDay = new Map();
    for (let i = DAYS - 1; i >= 0; i--) {
      const k = dayKey(new Date(now.getTime() - i * DAY_MS));
      const row = { date: k, signups: 0, confirmed: 0 };
      byDay.set(k, row);
      daily.push(row);
    }
    for (const r of rows) {
      if (r.createdAt >= sinceDays) { const d = byDay.get(dayKey(r.createdAt)); if (d) d.signups += 1; }
      if (r.completedAt && r.completedAt >= sinceDays) { const d = byDay.get(dayKey(r.completedAt)); if (d) d.confirmed += 1; }
    }

    // Who benefits: one row per referrer.
    const refs = new Map();
    for (const r of rows) {
      const k = r.referrerId;
      if (!refs.has(k)) {
        refs.set(k, {
          id: k, name: fullName(r.referrer), email: r.referrer?.email || null, avatarUrl: r.referrer?.avatarUrl || null,
          code: r.referrer?.referralCode || null, team: r.referrer?.team?.name || null,
          joined: 0, confirmed: 0, active7: 0, tokensEarned: 0, cashEarned: 0, lastInviteAt: r.createdAt,
        });
      }
      const s = refs.get(k);
      s.joined += 1;
      if (r.status === "COMPLETED") { s.confirmed += 1; s.tokensEarned += r.rewardTokens; s.cashEarned += r.rewardCash; }
      if (r.referred?.lastLoginAt && new Date(r.referred.lastLoginAt) >= since7) s.active7 += 1;
      if (r.createdAt > s.lastInviteAt) s.lastInviteAt = r.createdAt;
    }
    const referrers = [...refs.values()].sort((a, b) => b.confirmed - a.confirmed || b.joined - a.joined);

    const lastNudgeRecipients = lastNudge
      ? await prisma.notification.count({ where: { tag: { startsWith: lastNudge.tag.split(":").slice(0, 2).join(":") + ":" } } })
      : 0;

    res.json({
      totals: {
        signups: rows.length,
        confirmed: confirmed.length,
        pending: rows.length - confirmed.length,
        conversionPct: rows.length ? Math.round((confirmed.length / rows.length) * 100) : 0,
        active7: active7.length,
        referrers: refs.size,
        tokensPaid: confirmed.reduce((s, r) => s + r.rewardTokens, 0),
        cashPaid: confirmed.reduce((s, r) => s + r.rewardCash, 0),
        last7,
        prev7,
        shareOfPlayers: players ? Math.round((rows.length / players) * 1000) / 10 : 0,
      },
      daily,
      referrers: referrers.slice(0, 100),
      recent: rows.slice(0, 100).map((r) => ({
        id: r.id,
        status: r.status,
        createdAt: r.createdAt,
        completedAt: r.completedAt,
        rewardTokens: r.rewardTokens,
        rewardCash: r.rewardCash,
        referred: { id: r.referred.id, name: fullName(r.referred), email: r.referred.email, team: r.referred.team?.name || null, lastLoginAt: r.referred.lastLoginAt, emailVerified: !!r.referred.emailVerifiedAt },
        referrer: { id: r.referrer.id, name: fullName(r.referrer), code: r.referrer.referralCode },
      })),
      weeklyNudge: lastNudge
        ? { week: lastNudge.tag.split(":")[1] || null, sentAt: lastNudge.createdAt, recipients: lastNudgeRecipients }
        : null,
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/admin/referrals/remind — sends this week's invite nudge now
// (players who already have it this week are skipped).
async function sendReminderNow(req, res, next) {
  try {
    res.json(await sendWeeklyInviteReminder());
  } catch (err) {
    next(err);
  }
}

module.exports = { getReferralStats, sendReminderNow };
