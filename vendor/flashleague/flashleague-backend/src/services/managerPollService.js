const prisma = require("../config/db");
const { AUTHORITY, setAuthority } = require("./authorityService");
const { notifyUsers } = require("./pushService");

const POLL_DURATION_MS = 24 * 60 * 60 * 1000;
const PASS_RATIO = 0.51;

function fail(message, status = 409) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function pct(yes, no) {
  const total = yes + no;
  return total === 0 ? 0 : Math.round((yes / total) * 100);
}

/**
 * Pass ratio for a poll. An ELECTION against a sitting manager with high
 * authority (>= 70) needs 66% instead of 51%.
 */
async function requiredRatio(poll, db = prisma) {
  if (poll.kind === "NO_CONFIDENCE") return PASS_RATIO;
  const [team, sitting] = await Promise.all([
    db.team.findUnique({ where: { id: poll.teamId }, select: { managerAuthority: true } }),
    db.user.count({ where: { teamId: poll.teamId, role: "MANAGER", isBot: false } }),
  ]);
  return sitting > 0 && team && team.managerAuthority >= AUTHORITY.HIGH ? AUTHORITY.HIGH_PASS_RATIO : PASS_RATIO;
}

/**
 * Resolve one poll if it is OPEN and past `closesAt`. Idempotent — safe to
 * call from both the cron job and a lazy read (the OPEN → resolved flip is
 * conditional, so only one caller applies the outcome).
 *
 *   ELECTION      — YES share >= required ratio and the candidate is still a
 *                   non-bot squad member → candidate becomes MANAGER, every
 *                   current MANAGER of the team is demoted, authority resets.
 *   NO_CONFIDENCE — YES share >= 51% → the sitting manager is demoted (the
 *                   team is left without a manager until an election).
 *                   Otherwise the manager survives and authority recovers.
 */
async function resolvePoll(pollId) {
  const poll = await prisma.managerPoll.findUnique({ where: { id: pollId }, include: { votes: true, candidate: true } });
  if (!poll || poll.status !== "OPEN") return poll;
  if (Date.now() < new Date(poll.closesAt).getTime()) return poll;

  const yes = poll.votes.filter(v => v.choice === "YES").length;
  const no = poll.votes.filter(v => v.choice === "NO").length;
  const ratio = await requiredRatio(poll);
  const candidateOk = poll.candidate.teamId === poll.teamId && !poll.candidate.isBot;
  const candidateName = `${poll.candidate.firstName} ${poll.candidate.lastName}`;
  const noConfidence = poll.kind === "NO_CONFIDENCE";
  const stillManager = candidateOk && poll.candidate.role === "MANAGER";
  const passed = (noConfidence ? stillManager : candidateOk) && (yes + no) > 0 && yes / (yes + no) >= ratio;
  const now = new Date();

  const applied = await prisma.$transaction(async (tx) => {
    const flip = await tx.managerPoll.updateMany({
      where: { id: poll.id, status: "OPEN" },
      data: { status: passed ? "PASSED" : "FAILED", resolvedAt: now },
    });
    if (flip.count !== 1) return false;

    let text;
    if (noConfidence && passed) {
      await tx.user.updateMany({ where: { id: poll.candidateId, teamId: poll.teamId, role: "MANAGER" }, data: { role: "PLAYER" } });
      await tx.team.update({ where: { id: poll.teamId }, data: { managerAuthority: AUTHORITY.START } });
      text = `Vot de neîncredere încheiat — ${candidateName} a fost demis din funcția de manager (${pct(yes, no)}% DA). Echipa poate alege un nou manager.`;
    } else if (noConfidence) {
      if (stillManager) {
        const team = await tx.team.findUnique({ where: { id: poll.teamId }, select: { managerAuthority: true } });
        const value = Math.max(team.managerAuthority, AUTHORITY.SURVIVED_FLOOR);
        await setAuthority(poll.teamId, poll.candidateId, value, "SURVIVED_VOTE", { db: tx });
      }
      text = `Vot de neîncredere încheiat — ${candidateName} rămâne managerul echipei (${pct(yes, no)}% DA).`;
    } else if (passed) {
      await tx.user.updateMany({ where: { teamId: poll.teamId, role: "MANAGER" }, data: { role: "PLAYER" } });
      // Flag the new manager so the app can show them a one-time notice on
      // their next visit that the poll passed and they now run the team.
      await tx.user.update({ where: { id: poll.candidateId }, data: { role: "MANAGER", managerElectedAt: now } });
      await setAuthority(poll.teamId, poll.candidateId, AUTHORITY.START, "ELECTED", { db: tx });
      text = `Sondaj încheiat — ${candidateName} este noul manager al echipei (${pct(yes, no)}% DA).`;
    } else {
      const need = Math.round(ratio * 100);
      text = `Sondajul pentru ${candidateName} ca manager nu a trecut (${pct(yes, no)}% DA${need > 51 ? `, era nevoie de ${need}%` : ""}).`;
    }
    await tx.post.create({ data: { teamId: poll.teamId, authorId: poll.startedById, type: "TEXT", text } });
    return true;
  });
  if (applied && passed && !noConfidence) {
    notifyUsers([poll.candidateId], {
      title: "Ești noul manager! 🎉",
      body: `Coechipierii te-au ales manager (${pct(yes, no)}% DA). Intră să-ți conduci echipa.`,
      url: "/manager",
      tag: `manager-${poll.id}`,
    });
  }
  return prisma.managerPoll.findUnique({ where: { id: poll.id } });
}

async function resolveDuePolls() {
  const due = await prisma.managerPoll.findMany({
    where: { status: "OPEN", closesAt: { lte: new Date() } },
    select: { id: true },
  });
  for (const p of due) {
    try { await resolvePoll(p.id); } catch (err) { console.error("[manager-poll] resolve error:", err); }
  }
  return due.length;
}

module.exports = { resolvePoll, resolveDuePolls, requiredRatio, POLL_DURATION_MS, PASS_RATIO, pct };
