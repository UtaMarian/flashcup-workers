const { prisma, logger, pushService } = require("../shared");

const { isPushEnabled, sendToUsers } = pushService;
const { scheduleJob } = require("./scheduleJob");

const REMIND_BEFORE_MS = 10 * 60 * 1000;
const BATCH = 50;

/**
 * Every minute: for each match kicking off within the next 10 minutes that
 * hasn't been announced yet, pushes "your match starts soon" to the players
 * of both teams. kickoffReminderSentAt is claimed with a conditional update
 * before sending, so a match is announced at most once.
 */
async function sendKickoffReminders() {
  if (!isPushEnabled()) return 0;
  const now = new Date();
  const due = await prisma.match.findMany({
    where: {
      status: "SCHEDULED",
      kickoffReminderSentAt: null,
      scheduledAt: { gt: now, lte: new Date(now.getTime() + REMIND_BEFORE_MS) },
      homeTeamId: { not: null },
      awayTeamId: { not: null },
    },
    select: {
      id: true, scheduledAt: true, homeTeamId: true, awayTeamId: true,
      homeTeam: { select: { name: true } }, awayTeam: { select: { name: true } },
    },
    orderBy: { scheduledAt: "asc" },
    take: BATCH,
  });

  let sent = 0;
  for (const m of due) {
    const claim = await prisma.match.updateMany({ where: { id: m.id, kickoffReminderSentAt: null }, data: { kickoffReminderSentAt: now } });
    if (claim.count !== 1) continue;

    const players = await prisma.user.findMany({
      where: { teamId: { in: [m.homeTeamId, m.awayTeamId] }, isBot: false, status: "ACTIVE" },
      select: { id: true },
    });
    const minutes = Math.max(1, Math.round((new Date(m.scheduledAt).getTime() - now.getTime()) / 60000));
    const out = await sendToUsers(players.map((p) => p.id), {
      title: `${m.homeTeam.name} – ${m.awayTeam.name}`,
      body: `Meciul începe în ${minutes} ${minutes === 1 ? "minut" : "minute"}. Intră pe stadion și susține-ți echipa!`,
      url: `/matches/${m.id}`,
      tag: `kickoff-${m.id}`,
    }, { ttl: 15 * 60 });
    sent += out.sent;
  }
  if (sent) logger.info({ matches: due.length, sent }, "[push] Reamintiri de început de meci trimise");
  return sent;
}

function startPushRemindersJob() {
  scheduleJob("push-kickoff-reminders", "* * * * *", sendKickoffReminders);
  logger.info(`[push] Pornit — reamintiri de meci ${isPushEnabled() ? "active" : "DEZACTIVATE (lipsesc cheile VAPID)"}.`);
}

module.exports = { startPushRemindersJob, sendKickoffReminders };
