require("dotenv").config();

const http = require("http");
const { logger, GAME_TIMEZONE } = require("./shared");
const { HOLDER } = require("./jobs/jobLock");
const { startMatchScheduler } = require("./jobs/matchScheduler");
const { startEnergyRegenJob } = require("./jobs/energyJob");
const { startManagerPollJob } = require("./jobs/managerPollJob");
const { startEventsJob } = require("./jobs/eventsJob");
const { startPushRemindersJob } = require("./jobs/pushRemindersJob");
const { startPredictionRemindersJob } = require("./jobs/predictionRemindersJob");
const { startInviteReminderJob } = require("./jobs/inviteReminderJob");

// Background-jobs process for Flash Cup, separate from the HTTP API (which
// lives in the flashcup-backend repo and runs no cron of its own).
//
// Each job takes a JobLock lease before every tick (src/jobs/jobLock.js), so a
// second instance — an overlapping deploy, an accidental extra replica — just
// skips ticks instead of double-simulating matches or double-granting energy.
logger.info({ holder: HOLDER, timezone: GAME_TIMEZONE }, "Flash Cup worker pornit — rulează joburile de fundal.");
startMatchScheduler();
startEnergyRegenJob();
startManagerPollJob();
startEventsJob();
startPushRemindersJob();
startPredictionRemindersJob();
startInviteReminderJob();

// dailyBonusJob is intentionally NOT started — the daily gift is claimed
// manually from the in-app shop. The file is kept (see src/jobs/dailyBonusJob.js)
// only so the scheduled variant is one require away if that ever changes.

// Minimal HTTP endpoint. The cron jobs need no HTTP, but PaaS platforms that
// only offer a "web service" tier (Render free plan, Railway, etc.) require
// the process to bind $PORT and answer a health check; the admin "system
// status" card pings it too.
const port = process.env.PORT;
if (port) {
  http
    .createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", service: "flashcup-workers", uptimeSec: Math.round(process.uptime()) }));
    })
    .listen(port, () => logger.info(`[health] ascultă pe :${port}`));
}
