// Squad-filler bots — synthetic players (User.isBot = true) that give a team
// with fewer than 11 players a complete first XI, so matches always have a
// real scorer for every goal. Bots can't log in (no password), have no public
// profile, stay out of the admin Users tab and the admin stats, and a manager
// can kick them like any player — a kicked bot is left without a team until
// an admin deletes it (deleteUnassignedBots) or assigns it again.
const crypto = require("crypto");
const prisma = require("../config/db");
const { FORMATIONS } = require("../utils/formations");

const BOT_FORMATION = FORMATIONS["4-4-2"]; // GK, LB, DC, DC, RB, ML, MC, MC, MR, ST, ST
const MIN_SQUAD = 11;
const MAX_SQUAD = 30; // same cap as users.controller assignTeam
const ALL_POSITIONS = new Set(Object.values(FORMATIONS).flat());

const NATIONALITIES = [
  "RO", "MD", "GB", "ES", "IT", "DE", "FR", "PT", "NL", "BE", "BR", "AR", "UY", "CO", "MX",
  "US", "HR", "RS", "PL", "CZ", "HU", "BG", "GR", "TR", "UA", "SE", "NO", "DK", "CH", "AT",
  "SN", "NG", "GH", "SK", "MA", "JP", "KR",
];
const FIRST_NAMES = [
  "Andrei", "Mihai", "Alex", "Cristian", "Luca", "Gabriel", "Marco", "Radu", "Diego", "Bogdan",
  "Tomas", "Marius", "Vlad", "Daniel", "Adrian", "Sergio", "Pedro", "Nico", "Victor", "Jonas",
  "Leon", "Mateo", "Ivan", "Emil", "Hugo", "Karim", "Samuel", "Rafael", "Oskar", "Yuki",
];
const LAST_NAMES = [
  "Popescu", "Ionescu", "Stoica", "Marin", "Rusu", "Silva", "Costa", "Rossi", "Müller", "Novak",
  "Kovač", "Horvat", "Jansen", "Dubois", "Moreau", "García", "López", "Santos", "Petrov", "Nagy",
  "Kowalski", "Larsen", "Berg", "Yilmaz", "Diallo", "Mensah", "Tanaka", "Kim", "Fernández", "Ricci",
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

/** Admin list/response shape for a bot. */
const BOT_SELECT = {
  id: true, firstName: true, lastName: true, position: true, nationality: true, level: true,
  status: true, teamId: true, totalGoals: true, totalAssists: true, totalMatches: true, createdAt: true,
  team: { select: { id: true, name: true, colorHex: true, logoUrl: true } },
};

/** Data for one new level-1 bot. Unusable email (no password = no login). */
function botData({ position, nationality, firstName, lastName, teamId }) {
  return {
    email: `bot-${crypto.randomUUID()}@bots.flashcup.invalid`,
    passwordHash: null,
    firstName: firstName || pick(FIRST_NAMES),
    lastName: lastName || pick(LAST_NAMES),
    position,
    nationality: nationality || pick(NATIONALITIES),
    teamId: teamId || null,
    isBot: true,
    role: "PLAYER",
    level: 1,
    xp: 0,
    emailVerifiedAt: new Date(),
  };
}

/** Creates bots (inside `tx`) and opens their TeamHistory row when they join a team. */
async function insertBots(tx, specs) {
  const created = [];
  for (const spec of specs) {
    const bot = await tx.user.create({ data: botData(spec), select: { id: true, teamId: true } });
    if (bot.teamId) await tx.teamHistory.create({ data: { userId: bot.id, teamId: bot.teamId, reason: "JOINED" } });
    created.push(bot.id);
  }
  return created;
}

/**
 * Admin-created bots. `count` bots (1-11) for `teamId` (or none = free agent).
 * Without a position they take the 4-4-2 slots in order, so 11 fill a full XI.
 */
async function createBots({ teamId = null, position = null, nationality = null, firstName = null, lastName = null, count = 1 }) {
  const n = Math.max(1, Math.min(MIN_SQUAD, Number(count) || 1));
  if (position && !ALL_POSITIONS.has(position)) throw httpError(400, "Poziție invalidă.");
  if (nationality && !/^[A-Z]{2}$/.test(nationality)) throw httpError(400, "Naționalitate invalidă (cod ISO din 2 litere).");
  if (teamId) {
    const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true } });
    if (!team) throw httpError(404, "Echipa nu există.");
    const squad = await prisma.user.count({ where: { teamId } });
    if (squad + n > MAX_SQUAD) throw httpError(409, `Echipa ar depăși ${MAX_SQUAD} de jucători (are ${squad}).`);
  }
  const specs = Array.from({ length: n }, (_, i) => ({
    teamId,
    position: position || BOT_FORMATION[i % BOT_FORMATION.length],
    nationality,
    // A custom name only makes sense for a single bot.
    firstName: n === 1 ? firstName?.trim() || null : null,
    lastName: n === 1 ? lastName?.trim() || null : null,
  }));
  const ids = await prisma.$transaction((tx) => insertBots(tx, specs));
  return prisma.user.findMany({ where: { id: { in: ids } }, select: BOT_SELECT });
}

/**
 * The 4-4-2 positions a squad still lacks, given its players' positions —
 * e.g. a squad with a GK and two STs lacks the 8 slots in between. Each
 * player covers one matching slot.
 */
function missingPositions(squadPositions) {
  const left = [...squadPositions];
  return BOT_FORMATION.filter((pos) => {
    const i = left.indexOf(pos);
    if (i === -1) return true;
    left.splice(i, 1);
    return false;
  });
}

/**
 * Tops every team up to 11 ACTIVE players with level-1 bots — only as many
 * as are missing. Bots take the 4-4-2 positions nobody covers yet; if the
 * squad has more than one player in a position (so fewer gaps than missing
 * players), the rest follow the 4-4-2 order.
 * Returns [{ teamId, name, before, added }].
 */
async function fillIncompleteTeams() {
  const teams = await prisma.team.findMany({
    select: { id: true, name: true, players: { where: { status: "ACTIVE" }, select: { position: true } } },
  });
  const result = [];
  for (const team of teams) {
    const active = team.players.length;
    if (active >= MIN_SQUAD) continue;
    const total = await prisma.user.count({ where: { teamId: team.id } });
    const needed = Math.min(MIN_SQUAD - active, Math.max(0, MAX_SQUAD - total));
    const gaps = missingPositions(team.players.map((p) => p.position));
    const positions = [...gaps, ...BOT_FORMATION].slice(0, needed);
    const specs = positions.map((position) => ({ teamId: team.id, position }));
    if (!specs.length) continue;
    await prisma.$transaction((tx) => insertBots(tx, specs));
    result.push({ teamId: team.id, name: team.name, before: active, added: specs.length });
  }
  return result;
}

async function listBots({ teamId } = {}) {
  const where = { isBot: true, ...(teamId ? { teamId: teamId === "none" ? null : teamId } : {}) };
  const [bots, total, unassigned] = await Promise.all([
    prisma.user.findMany({ where, select: BOT_SELECT, orderBy: [{ teamId: "asc" }, { createdAt: "asc" }] }),
    prisma.user.count({ where: { isBot: true } }),
    prisma.user.count({ where: { isBot: true, teamId: null } }),
  ]);
  return { bots, total, unassigned };
}

/** Moves a bot to another team (or none), keeping TeamHistory in step. */
async function assignBotTeam(botId, teamId) {
  const bot = await prisma.user.findUnique({ where: { id: botId }, select: { id: true, isBot: true, teamId: true } });
  if (!bot || !bot.isBot) throw httpError(404, "Botul nu există.");
  teamId = teamId || null;
  if (teamId === bot.teamId) return prisma.user.findUnique({ where: { id: botId }, select: BOT_SELECT });
  if (teamId) {
    const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true } });
    if (!team) throw httpError(404, "Echipa nu există.");
    const squad = await prisma.user.count({ where: { teamId } });
    if (squad >= MAX_SQUAD) throw httpError(409, `Echipa are deja lotul complet (${MAX_SQUAD} de jucători).`);
  }
  await prisma.$transaction([
    ...(bot.teamId ? [prisma.teamHistory.updateMany({
      where: { userId: bot.id, teamId: bot.teamId, leftAt: null },
      data: { leftAt: new Date(), reason: teamId ? "TRANSFERRED" : "KICKED" },
    })] : []),
    prisma.user.update({ where: { id: bot.id }, data: { teamId } }),
    ...(teamId ? [prisma.teamHistory.create({
      data: { userId: bot.id, teamId, reason: bot.teamId ? "TRANSFERRED" : "JOINED" },
    })] : []),
  ]);
  return prisma.user.findUnique({ where: { id: botId }, select: BOT_SELECT });
}

/**
 * Permanently deletes every bot without a team. Their past goals/assists stay
 * on the match sheet as an anonymous "Bot" (scorerId/assistId set to null);
 * everything else tied to them is removed first so the FKs let go.
 */
async function deleteUnassignedBots() {
  const rows = await prisma.user.findMany({ where: { isBot: true, teamId: null }, select: { id: true } });
  const ids = rows.map((r) => r.id);
  if (!ids.length) return 0;
  const inIds = { in: ids };

  await prisma.$transaction(async (tx) => {
    await tx.matchEvent.updateMany({ where: { scorerId: inIds }, data: { scorerId: null } });
    await tx.matchEvent.updateMany({ where: { assistId: inIds }, data: { assistId: null } });
    await tx.lineup.updateMany({ where: { captainId: inIds }, data: { captainId: null } });
    await tx.lineup.updateMany({ where: { penaltyTakerId: inIds }, data: { penaltyTakerId: null } });
    await tx.lineup.updateMany({ where: { cornerTakerId: inIds }, data: { cornerTakerId: null } });

    const offers = await tx.transferOffer.findMany({ where: { targetUserId: inIds }, select: { id: true } });
    const listings = await tx.transferListing.findMany({ where: { playerId: inIds }, select: { id: true } });
    const listingIds = { in: listings.map((l) => l.id) };
    await tx.transferOffer.deleteMany({ where: { OR: [{ id: { in: offers.map((o) => o.id) } }, { listingId: listingIds }] } });
    await tx.transferListing.deleteMany({ where: { id: listingIds } });
    await tx.transfer.deleteMany({ where: { playerId: inIds } });

    await tx.teamHistory.deleteMany({ where: { userId: inIds } });
    await tx.trophyPlayer.deleteMany({ where: { userId: inIds } });
    await tx.matchReward.deleteMany({ where: { userId: inIds } });
    await tx.levelUpReward.deleteMany({ where: { userId: inIds } });
    await tx.seasonInfluenceReward.deleteMany({ where: { userId: inIds } });
    await tx.user.deleteMany({ where: { id: inIds, isBot: true, teamId: null } });
  }, { timeout: 60000 });
  return ids.length;
}

module.exports = { createBots, fillIncompleteTeams, listBots, assignBotTeam, deleteUnassignedBots, NATIONALITIES };
