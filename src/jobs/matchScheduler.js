const cron = require("node-cron");
const { logger, liveMatchService } = require("../shared");

const { runLiveTick } = liveMatchService;

/**
 * Runs every minute and drives every match through its lifecycle
 * (liveMatchService.runLiveTick):
 *   - SCHEDULED matches whose kickoff has passed go LIVE — a broadcast window
 *     of GameSettings.liveMatchMinutes (default 15) during which fans watch
 *     the events unfold, chant and chat; with live broadcasts off (0), or for
 *     kickoffs missed by more than a whole window, they're simulated instantly;
 *   - LIVE matches get their crowd segments resolved and, once the window is
 *     over, are finalized (result, XP, rewards, predictions, cup progression).
 * Run exactly ONE worker — node-cron has no leader election.
 */
function startMatchScheduler() {
  cron.schedule("* * * * *", async () => {
    try {
      const out = await runLiveTick();
      if (out.started || out.instant || out.finalized) {
        logger.info(out, "[match-scheduler] Tick");
      }
    } catch (err) {
      logger.error({ err }, "[match-scheduler] Eroare");
    }
  });

  logger.info("[match-scheduler] Pornit — meciurile live sunt gestionate în fiecare minut.");
}

module.exports = { startMatchScheduler };
