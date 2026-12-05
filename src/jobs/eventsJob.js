const { logger, eventsService } = require("../shared");

const { syncEventStatuses } = eventsService;
const { scheduleJob } = require("./scheduleJob");

/**
 * Every minute: advances event lifecycle by wall-clock time —
 * SCHEDULED → ACTIVE once startsAt passes, ACTIVE → ENDED once endsAt does.
 * Read paths also do this lazily; this job keeps the admin list and the
 * player banner honest even when nobody is hitting those endpoints.
 */
function startEventsJob() {
  scheduleJob("events", "* * * * *", syncEventStatuses);
  logger.info("[events] Pornit — sincronizează stările evenimentelor în fiecare minut.");
}

module.exports = { startEventsJob };
