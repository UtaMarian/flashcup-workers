// Distributed, non-reentrant lock for background jobs, backed by the JobLock
// table (one row per job name).
//
// Why not pg_advisory_lock: the runtime DATABASE_URL goes through Neon's
// transaction-mode pooler, where a session-level advisory lock can be taken
// on one server connection and "released" on another. A lease row works the
// same through any pooler.
//
// A runner acquires the lease with a single atomic upsert that only succeeds
// when the row is missing or its lease has expired. While the job runs, a
// heartbeat keeps pushing the expiry forward, so a long tick (many matches to
// finalize) is never stolen; if the process dies, the lease simply lapses
// after LEASE_MS and another runner takes over. All times come from the
// database clock, so instances with skewed clocks still agree.
const os = require("os");
const crypto = require("crypto");
const { prisma, logger } = require("../shared");

const HOLDER = `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString("hex")}`;
const LEASE_MS = 90 * 1000;
const HEARTBEAT_MS = 30 * 1000;

// Prisma stores DateTime as UTC in `timestamp without time zone`, so compare
// against the UTC wall clock rather than now() (a timestamptz).
async function acquire(name) {
  const rows = await prisma.$queryRaw`
    INSERT INTO "JobLock" ("name", "holder", "lockedUntil", "updatedAt")
    VALUES (${name}, ${HOLDER}, (now() AT TIME ZONE 'UTC') + (${LEASE_MS} * INTERVAL '1 millisecond'), now() AT TIME ZONE 'UTC')
    ON CONFLICT ("name") DO UPDATE SET
      "holder" = EXCLUDED."holder",
      "lockedUntil" = EXCLUDED."lockedUntil",
      "updatedAt" = EXCLUDED."updatedAt"
    WHERE "JobLock"."lockedUntil" < (now() AT TIME ZONE 'UTC')
    RETURNING "name"`;
  return rows.length === 1;
}

function extend(name) {
  return prisma.$executeRaw`
    UPDATE "JobLock"
    SET "lockedUntil" = (now() AT TIME ZONE 'UTC') + (${LEASE_MS} * INTERVAL '1 millisecond'),
        "updatedAt" = now() AT TIME ZONE 'UTC'
    WHERE "name" = ${name} AND "holder" = ${HOLDER}`;
}

function release(name) {
  return prisma.$executeRaw`
    UPDATE "JobLock"
    SET "lockedUntil" = now() AT TIME ZONE 'UTC', "updatedAt" = now() AT TIME ZONE 'UTC'
    WHERE "name" = ${name} AND "holder" = ${HOLDER}`;
}

/**
 * Runs `fn` only if this process gets the `name` lease; otherwise skips and
 * returns { skipped: true }. Never runs two copies of the same job at once,
 * neither across instances nor across overlapping ticks of one process.
 */
async function withJobLock(name, fn) {
  if (!(await acquire(name))) return { skipped: true };

  const beat = setInterval(() => {
    extend(name).catch((err) => logger.warn({ err, job: name }, "[job-lock] heartbeat eșuat"));
  }, HEARTBEAT_MS);
  beat.unref?.();

  try {
    return { skipped: false, result: await fn() };
  } finally {
    clearInterval(beat);
    await release(name).catch((err) => logger.warn({ err, job: name }, "[job-lock] eliberare eșuată"));
  }
}

module.exports = { withJobLock, HOLDER, LEASE_MS };
