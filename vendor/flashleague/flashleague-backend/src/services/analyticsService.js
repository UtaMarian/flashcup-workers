// Lightweight product analytics for the admin stats dashboard.
//
// Everything here is fire-and-forget: a failed analytics write is logged and
// swallowed, never surfaced to the player or allowed to break gameplay. All
// counters are per-day upserts (INSERT … ON CONFLICT … DO UPDATE), so they are
// safe under concurrency and across several API instances. Days are the
// database's CURRENT_DATE (UTC).

const prisma = require("../config/db");
const logger = require("../config/logger");

const warn = (what) => (err) => logger.warn({ err: err.message }, `[analytics] ${what} failed`);

// userId -> "YYYY-MM-DD" of the last activity row written by this process, so
// an active player costs one INSERT per day, not one per request.
const seenToday = new Map();
const utcDay = () => new Date().toISOString().slice(0, 10);

/** Marks a real (non-bot) user as active today. */
function markActive(user) {
  if (!user || user.isBot) return;
  const day = utcDay();
  if (seenToday.get(user.id) === day) return;
  if (seenToday.size > 100000) seenToday.clear();
  seenToday.set(user.id, day);
  prisma.$executeRaw`
    INSERT INTO "UserActivityDay" ("userId", "day") VALUES (${user.id}, CURRENT_DATE)
    ON CONFLICT DO NOTHING`
    .catch((err) => { seenToday.delete(user.id); warn("markActive")(err); });
}

/** Counts one (or n) uses of a feature today. */
function trackFeature(feature, n = 1) {
  prisma.$executeRaw`
    INSERT INTO "FeatureUsageDay" ("day", "feature", "count") VALUES (CURRENT_DATE, ${feature}, ${n})
    ON CONFLICT ("day", "feature") DO UPDATE SET "count" = "FeatureUsageDay"."count" + EXCLUDED."count"`
    .catch(warn("trackFeature"));
}

/**
 * Records currency entering player wallets (positive amounts — rewards,
 * prizes, purchases) or leaving them (negative — choreographies, stakes…).
 * `reason` is a short UPPER_SNAKE label shown on the dashboard.
 */
function trackEconomy(reason, { cash = 0, tokens = 0 } = {}) {
  const rows = [["CASH", Math.round(cash)], ["TOKENS", Math.round(tokens)]].filter(([, a]) => a);
  for (const [currency, amount] of rows) {
    prisma.$executeRaw`
      INSERT INTO "EconomyDay" ("day", "currency", "reason", "amount", "events")
      VALUES (CURRENT_DATE, ${currency}, ${reason}, ${amount}, 1)
      ON CONFLICT ("day", "currency", "reason") DO UPDATE SET
        "amount" = "EconomyDay"."amount" + EXCLUDED."amount",
        "events" = "EconomyDay"."events" + 1`
      .catch(warn("trackEconomy"));
  }
}

module.exports = { markActive, trackFeature, trackEconomy };
