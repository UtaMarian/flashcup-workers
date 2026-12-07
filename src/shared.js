/**
 * Single coupling point between this repo and the Flash Cup backend.
 *
 * The backend code the jobs need is a committed copy at
 * `vendor/flashleague/flashleague-backend` (refresh it with
 * `npm run sync-backend` — see scripts/sync-backend.cjs). All the domain logic
 * the cron jobs use (match simulation, event lifecycle, manager polls, push
 * notifications, the Prisma client, the logger) lives there and is re-exported
 * here, so the job files stay tiny and there is exactly one path to update if
 * the backend layout changes.
 *
 * Requires `prisma generate` to have run (see package.json `postinstall`).
 */
const path = require("path");

const BACKEND_SRC = path.join(
  __dirname,
  "..",
  "vendor",
  "flashleague",
  "flashleague-backend",
  "src"
);

// Pins process.env.TZ to the game time zone (GAME_TIMEZONE, default
// Europe/Bucharest) before anything computes kickoff windows or "today".
const timezone = require(path.join(BACKEND_SRC, "config/timezone"));
const prisma = require(path.join(BACKEND_SRC, "config/db"));
const logger = require(path.join(BACKEND_SRC, "config/logger"));
const matchService = require(path.join(BACKEND_SRC, "services/matchService"));
const liveMatchService = require(path.join(BACKEND_SRC, "services/liveMatchService"));
const eventsService = require(path.join(BACKEND_SRC, "services/eventsService"));
const managerPollService = require(path.join(BACKEND_SRC, "services/managerPollService"));
const pushService = require(path.join(BACKEND_SRC, "services/pushService"));
const predictionNotifyService = require(path.join(BACKEND_SRC, "services/predictionNotifyService"));
const inviteReminderService = require(path.join(BACKEND_SRC, "services/inviteReminderService"));
const dailyBonus = require(path.join(BACKEND_SRC, "utils/dailyBonus"));

module.exports = {
  GAME_TIMEZONE: timezone.GAME_TIMEZONE,
  prisma,
  logger,
  matchService,
  liveMatchService,
  eventsService,
  managerPollService,
  pushService,
  predictionNotifyService,
  inviteReminderService,
  dailyBonus,
};
