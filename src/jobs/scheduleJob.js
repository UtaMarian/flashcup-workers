const cron = require("node-cron");
const { logger } = require("../shared");
const { withJobLock } = require("./jobLock");

/**
 * Schedules `fn` on `cronExpr`, guarded by a JobLock lease named `name`:
 * only one runner (in any worker instance) executes a given job at a time,
 * and a tick that is still running makes the next one skip instead of
 * overlapping it. Errors are logged, never thrown into node-cron.
 */
function scheduleJob(name, cronExpr, fn) {
  cron.schedule(cronExpr, async () => {
    try {
      const out = await withJobLock(name, fn);
      if (out.skipped) logger.debug({ job: name }, "[jobs] tick sărit — rulează deja în altă parte");
    } catch (err) {
      logger.error({ err, job: name }, "[jobs] Eroare");
    }
  });
}

module.exports = { scheduleJob };
