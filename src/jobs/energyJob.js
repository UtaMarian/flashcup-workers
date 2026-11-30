const cron = require("node-cron");
const { prisma, logger, eventsService } = require("../shared");

const { getActiveEvent } = eventsService;

const REGEN_INTERVAL_MS = 5 * 60 * 1000; // +1 energy every 5 minutes (default)
const ENERGY_CAP = 100;

/**
 * Regenerates energy for every user, +1 per 5-minute tick elapsed since
 * their lastEnergyRegenAt, capped at 100. Users already at 100 just have
 * their timer reset to now, so idle time at the cap isn't "banked" for an
 * instant refill the moment they spend energy again.
 */
async function regenerateEnergy() {
  const now = new Date();

  // A live FAST_ENERGY_REGEN event shortens the per-tick interval.
  const fastRegen = await getActiveEvent("FAST_ENERGY_REGEN");
  const interval = Math.max(10000, fastRegen?.config?.intervalMs || REGEN_INTERVAL_MS);

  // Two set-based statements instead of loading every user and issuing one
  // UPDATE each. Energy is computed from the row's *current* value inside the
  // UPDATE, so a concurrent training session / match / purchase is never
  // overwritten by a stale read (the old per-user absolute write could undo it).
  const regenerated = await prisma.$executeRaw`
    WITH t AS (
      SELECT "id",
             FLOOR(EXTRACT(EPOCH FROM (${now}::timestamp - "lastEnergyRegenAt")) * 1000 / ${interval})::int AS ticks
      FROM "User"
      WHERE "energy" < ${ENERGY_CAP}
        AND "lastEnergyRegenAt" <= ${now}::timestamp - (${interval} * INTERVAL '1 millisecond')
    )
    UPDATE "User" u SET
      "energy" = LEAST(${ENERGY_CAP}, u."energy" + t.ticks),
      "lastEnergyRegenAt" = u."lastEnergyRegenAt" + (t.ticks * ${interval} * INTERVAL '1 millisecond')
    FROM t
    WHERE u."id" = t."id" AND t.ticks >= 1 AND u."energy" < ${ENERGY_CAP}`;

  // Users already at/above the cap just have their timer reset, so idle time
  // at the cap isn't "banked" for an instant refill later.
  const reset = await prisma.$executeRaw`
    UPDATE "User" SET "lastEnergyRegenAt" = ${now}::timestamp
    WHERE "energy" >= ${ENERGY_CAP}
      AND "lastEnergyRegenAt" < ${now}::timestamp - (${interval} * INTERVAL '1 millisecond')`;

  if (regenerated || reset) logger.debug?.({ regenerated, reset }, "[energy-regen] tick");
}

function startEnergyRegenJob() {
  cron.schedule("* * * * *", async () => {
    try {
      await regenerateEnergy();
    } catch (err) {
      logger.error({ err }, "[energy-regen] Eroare");
    }
  });

  logger.info("[energy-regen] Pornit — regenerează +1 energie la fiecare 5 minute.");
}

module.exports = { startEnergyRegenJob };
