const { logger, inviteReminderService } = require("../shared");

const { sendWeeklyInviteReminder } = inviteReminderService;
const { scheduleJob } = require("./scheduleJob");

/**
 * Sundays at 18:00 (game time zone): reminds recently active players to
 * invite their friends — in-app inbox + Web Push, opening the Invite tab
 * (/friends?tab=invite). Once per player per ISO week, so a re-run or a
 * manual "send now" from the admin panel never sends it twice.
 * See inviteReminderService.
 */
function startInviteReminderJob() {
  scheduleJob("invite-weekly-reminder", "0 18 * * 0", sendWeeklyInviteReminder);
  logger.info("[invitații] Pornit — notificarea săptămânală de invitații duminica la 18:00.");
}

module.exports = { startInviteReminderJob };
