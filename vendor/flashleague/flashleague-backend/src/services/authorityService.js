// Manager authority — a 0-100 score on Team.managerAuthority for the club's
// current (non-bot) manager.
//
//   Moves:   win +3 / loss −3 (derby ×2), draws 0.
//   Perks:   >= 70  → +10% club budget at season close (capped), and a
//                     replacement election needs 66% instead of 51%.
//   Limits:  <  40  → the manager can no longer kick players.
//            <  20  → an automatic 24h no-confidence vote opens; if the squad
//                     backs the manager, authority recovers to 35.
//   Reset:   50 whenever a new manager is elected or the old one is removed.
//
// Every change is written to ManagerAuthorityLog so the club page can show
// the history.
const prisma = require("../config/db");

const AUTHORITY = {
  START: 50,
  MIN: 0,
  MAX: 100,
  WIN: 3,
  LOSS: -3,
  DERBY_MULT: 2,
  HIGH: 70,
  KICK_MIN: 40,
  CRISIS: 20,
  SURVIVED_FLOOR: 35,
  BUDGET_BONUS_PCT: 0.10,
  BUDGET_BONUS_CAP: 50000,
  HIGH_PASS_RATIO: 0.66,
  POLL_DURATION_MS: 24 * 60 * 60 * 1000,
};

function tierOf(value) {
  if (value >= AUTHORITY.HIGH) return "HIGH";
  if (value >= AUTHORITY.KICK_MIN) return "STABLE";
  if (value >= AUTHORITY.CRISIS) return "SHAKY";
  return "CRISIS";
}

function currentManager(teamId, db = prisma) {
  return db.user.findFirst({
    where: { teamId, role: "MANAGER", isBot: false },
    select: { id: true, firstName: true, lastName: true },
  });
}

/** Set authority to an absolute value (clamped) and log it. */
async function setAuthority(teamId, managerId, value, reason, { label = null, db = prisma } = {}) {
  const v = Math.max(AUTHORITY.MIN, Math.min(AUTHORITY.MAX, Math.round(value)));
  const before = await db.team.findUnique({ where: { id: teamId }, select: { managerAuthority: true } });
  if (!before) return null;
  await db.team.update({ where: { id: teamId }, data: { managerAuthority: v } });
  await db.managerAuthorityLog.create({
    data: { teamId, managerId, delta: v - before.managerAuthority, value: v, reason, label },
  });
  return v;
}

/**
 * Relative change for the team's current manager (no-op without one). The
 * clamp happens in SQL so concurrent results can't overwrite each other.
 */
async function adjustAuthority(teamId, delta, reason, { label = null, matchId = null, db = prisma } = {}) {
  if (!delta) return null;
  const manager = await currentManager(teamId, db);
  if (!manager) return null;
  const [row] = await db.$queryRaw`
    UPDATE "Team" SET "managerAuthority" = LEAST(${AUTHORITY.MAX}, GREATEST(${AUTHORITY.MIN}, "managerAuthority" + ${delta}))
    WHERE "id" = ${teamId}
    RETURNING "managerAuthority"`;
  if (!row) return null;
  await db.managerAuthorityLog.create({
    data: { teamId, managerId: manager.id, delta, value: row.managerAuthority, reason, label, matchId },
  });
  return { value: row.managerAuthority, manager };
}

/**
 * Opens the automatic no-confidence vote (one OPEN poll per team at most —
 * an election already running is challenge enough).
 */
async function maybeStartNoConfidence(teamId, manager) {
  const open = await prisma.managerPoll.findFirst({ where: { teamId, status: "OPEN" }, select: { id: true } });
  if (open) return null;
  const name = `${manager.firstName} ${manager.lastName}`;
  const [poll] = await prisma.$transaction([
    prisma.managerPoll.create({
      data: {
        teamId,
        kind: "NO_CONFIDENCE",
        candidateId: manager.id,
        startedById: manager.id,
        closesAt: new Date(Date.now() + AUTHORITY.POLL_DURATION_MS),
      },
    }),
    prisma.post.create({
      data: {
        teamId,
        authorId: manager.id,
        type: "TEXT",
        text: `Vot de neîncredere — autoritatea managerului ${name} a scăzut sub ${AUTHORITY.CRISIS}. Lotul decide în 24h dacă rămâne pe bancă.`,
      },
    }),
  ]);
  return poll;
}

/**
 * Called once per finalized match (after the PLAYED flip, so it can't run
 * twice). Draws don't move authority.
 */
async function applyMatchResult(match, winnerTeamId, isDerby) {
  if (!winnerTeamId) return;
  const sides = [
    { teamId: match.homeTeamId, opp: match.awayTeam?.name },
    { teamId: match.awayTeamId, opp: match.homeTeam?.name },
  ];
  for (const side of sides) {
    if (!side.teamId) continue;
    const won = side.teamId === winnerTeamId;
    const delta = (won ? AUTHORITY.WIN : AUTHORITY.LOSS) * (isDerby ? AUTHORITY.DERBY_MULT : 1);
    const reason = `${isDerby ? "DERBY_" : ""}${won ? "WIN" : "LOSS"}`;
    try {
      const res = await adjustAuthority(side.teamId, delta, reason, { label: side.opp || null, matchId: match.id });
      if (res && res.value < AUTHORITY.CRISIS) await maybeStartNoConfidence(side.teamId, res.manager);
    } catch (err) {
      console.error("[authority] match update failed:", err.message);
    }
  }
}

/** Season close: +10% budget (capped) for clubs whose manager holds >= 70. */
async function awardSeasonAuthorityBonus(tx) {
  const teams = await tx.team.findMany({
    where: { managerAuthority: { gte: AUTHORITY.HIGH }, players: { some: { role: "MANAGER", isBot: false } } },
    select: { id: true, budget: true, managerAuthority: true, players: { where: { role: "MANAGER", isBot: false }, select: { id: true }, take: 1 } },
  });
  for (const t of teams) {
    const bonus = Math.min(AUTHORITY.BUDGET_BONUS_CAP, Math.round(Math.max(0, t.budget) * AUTHORITY.BUDGET_BONUS_PCT));
    if (bonus <= 0) continue;
    await tx.team.update({ where: { id: t.id }, data: { budget: { increment: bonus } } });
    await tx.managerAuthorityLog.create({
      data: { teamId: t.id, managerId: t.players[0].id, delta: 0, value: t.managerAuthority, reason: "SEASON_BONUS", label: String(bonus) },
    });
  }
}

/** Public read for the club page / manager panel. */
async function getAuthority(teamId) {
  const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true, managerAuthority: true } });
  if (!team) return null;
  const [manager, log] = await Promise.all([
    currentManager(teamId),
    prisma.managerAuthorityLog.findMany({
      where: { teamId },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { id: true, delta: true, value: true, reason: true, label: true, createdAt: true, managerId: true },
    }),
  ]);
  return {
    value: team.managerAuthority,
    tier: tierOf(team.managerAuthority),
    manager,
    // Only the sitting manager's history is relevant to their standing.
    log: manager ? log.filter(l => l.managerId === manager.id) : [],
    thresholds: { high: AUTHORITY.HIGH, kickMin: AUTHORITY.KICK_MIN, crisis: AUTHORITY.CRISIS },
  };
}

module.exports = {
  AUTHORITY, tierOf, currentManager, setAuthority, adjustAuthority,
  applyMatchResult, maybeStartNoConfidence, awardSeasonAuthorityBonus, getAuthority,
};
