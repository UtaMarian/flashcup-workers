const { logger, predictionNotifyService } = require("../shared");

const { notifyUncollectedPredictions } = predictionNotifyService;
const { scheduleJob } = require("./scheduleJob");

/**
 * Every 5 minutes: tells players who have uncollected prediction winnings
 * (cash from WON picks, group token rewards) to collect them — once when they
 * appear, and once more if still uncollected 24h later. In-app inbox + Web
 * Push; at most one per player per hour. See predictionNotifyService.
 */
function startPredictionRemindersJob() {
  scheduleJob("prediction-collect-reminders", "*/5 * * * *", notifyUncollectedPredictions);
  logger.info("[predicții] Pornit — notificări pentru câștigurile necolectate la fiecare 5 minute.");
}

module.exports = { startPredictionRemindersJob };
