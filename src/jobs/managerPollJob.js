const { logger, managerPollService } = require("../shared");

const { resolveDuePolls } = managerPollService;
const { scheduleJob } = require("./scheduleJob");

/**
 * Every minute: closes any manager-election poll whose 24h window has
 * elapsed and applies its result (see managerPollService.resolvePoll).
 */
function startManagerPollJob() {
  scheduleJob("manager-polls", "* * * * *", async () => {
    const n = await resolveDuePolls();
    if (n) logger.info({ count: n }, "[manager-poll] Sondaje încheiate");
  });
  logger.info("[manager-poll] Pornit — verifică sondajele de manager în fiecare minut.");
}

module.exports = { startManagerPollJob };
