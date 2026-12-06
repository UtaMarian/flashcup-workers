// League pyramid — permanent Division rows (country + tier) behind the
// per-season LIGA editions. See the Division model in prisma/schema.prisma.
//
// The pyramid can only be reshaped in the off-season (Season.status =
// OFF_SEASON, between seasonService.closeSeason() and startNewSeason()):
// creating / editing / removing divisions, creating clubs and moving clubs
// between divisions. During a season every write here is refused.
const prisma = require("../config/db");

const MIN_SQUAD = 11;
const MIN_TEAMS = 2;

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

/** Normalises an admin-typed country/flag code: "ro" → "RO"; "" → null. */
function normalizeCode(code) {
  const c = String(code || "").trim().toUpperCase();
  return c || null;
}

/**
 * A free countryCode for a new tier-1 division: the flag itself when no
 * tier-1 division uses it yet, otherwise a placeholder "LIGA<n>" (same scheme
 * as the backfill migration) the admin can rename in the off-season.
 */
async function freeTopTierCountryCode(client, flag) {
  const code = normalizeCode(flag);
  if (code && code !== "INT") {
    const taken = await client.division.findUnique({ where: { countryCode_tier: { countryCode: code, tier: 1 } } });
    if (!taken) return code;
  }
  for (let n = (await client.division.count()) + 1; ; n++) {
    const candidate = `LIGA${n}`;
    const taken = await client.division.findFirst({ where: { countryCode: candidate } });
    if (!taken) return candidate;
  }
}

/**
 * Legacy path (POST /api/leagues): every LIGA must sit in a Division. Creates
 * a tier-1 division mirroring the league's settings and returns
 * { divisionId, countryCode } to store on the league.
 */
async function createDivisionForLeague(client, { name, flag, qualifyChampionsSlots, qualifyInternationalSlots, matchDayStartHour, matchDayEndHour, daysBetweenRounds, doubleRoundRobin }) {
  const countryCode = await freeTopTierCountryCode(client, flag);
  const division = await client.division.create({
    data: {
      name, countryCode, flag: normalizeCode(flag), tier: 1, active: true,
      qualifyChampionsSlots, qualifyInternationalSlots,
      matchDayStartHour, matchDayEndHour, daysBetweenRounds, doubleRoundRobin,
    },
  });
  return { divisionId: division.id, countryCode };
}

let regionNames = null;
/**
 * Display name of a division's country: the admin-set countryName, else the
 * Romanian name of its flag / ISO code ("RO" → "România"), else null.
 */
function countryDisplayName(division) {
  if (division?.countryName) return division.countryName;
  const code = [division?.flag, division?.countryCode].find(c => /^[A-Z]{2}$/.test(c || ""));
  if (!code) return null;
  try {
    regionNames = regionNames || new Intl.DisplayNames(["ro"], { type: "region" });
    const name = regionNames.of(code);
    return name && name !== code ? name : null;
  } catch { return null; }
}

/** The divisionId a club gets when it is put in `league` (only a LIGA carries one). */
function divisionIdOfLeague(league) {
  return league && league.type === "LIGA" ? league.divisionId || null : null;
}

// ---------------------------------------------------------------------------
// Off-season gate
// ---------------------------------------------------------------------------

/** The current season (lazy require — seasonService requires this module). */
function currentSeason() {
  return require("./seasonService").getOrCreateCurrentSeason();
}

/** Throws 409 unless the pyramid may be edited right now (off-season). */
async function assertEditable() {
  const season = await currentSeason();
  if (season.status !== "OFF_SEASON") {
    throw httpError(409, `Piramida se poate modifica doar în intersezon. Sezonul ${season.number} este în desfășurare — încheie-l mai întâi.`);
  }
  return season;
}

// ---------------------------------------------------------------------------
// Validation + overview
// ---------------------------------------------------------------------------

const TEAM_SELECT = {
  id: true, name: true, city: true, colorHex: true, colorHex2: true, logoUrl: true, divisionId: true, leagueId: true,
  _count: { select: { players: { where: { status: "ACTIVE" } } } },
};

/**
 * Checks the pyramid the next season would be built from.
 *   errors   — block startNewSeason (an active division with < 2 clubs, or no
 *              active division at all);
 *   warnings — allowed but worth a look (clubs outside every division, squads
 *              short of 11, gaps between tiers, slots that will be ignored).
 */
async function validatePyramid(client = prisma) {
  const divisions = await client.division.findMany({
    where: { active: true },
    include: { teams: { select: TEAM_SELECT } },
    orderBy: [{ countryCode: "asc" }, { tier: "asc" }],
  });
  const errors = [];
  const warnings = [];

  if (divisions.length === 0) errors.push("Nu există nicio divizie activă.");

  const tiersByCountry = new Map();
  for (const d of divisions) {
    if (!tiersByCountry.has(d.countryCode)) tiersByCountry.set(d.countryCode, []);
    tiersByCountry.get(d.countryCode).push(d.tier);
  }

  for (const d of divisions) {
    const n = d.teams.length;
    if (n < MIN_TEAMS) errors.push(`${d.name}: are ${n} echipe (minimum ${MIN_TEAMS}).`);
    const short = d.teams.filter(t => t._count.players < MIN_SQUAD).length;
    if (short) warnings.push(`${d.name}: ${short} echipe au sub ${MIN_SQUAD} jucători — completează-le cu boți.`);

    const tiers = tiersByCountry.get(d.countryCode);
    const hasAbove = tiers.includes(d.tier - 1);
    const hasBelow = tiers.includes(d.tier + 1);
    if (d.tier > 1 && !hasAbove) warnings.push(`${d.name}: nu există divizia de nivel ${d.tier - 1} în ${d.countryCode} — promovarea nu se aplică.`);
    if (d.promotionSlots > 0 && !hasAbove && d.tier === 1) warnings.push(`${d.name}: locurile de promovare sunt ignorate (nivel 1).`);
    if (d.relegationSlots > 0 && !hasBelow) warnings.push(`${d.name}: locurile de retrogradare sunt ignorate (nu există nivelul ${d.tier + 1}).`);
    if (d.promotionSlots + d.relegationSlots > n && n >= MIN_TEAMS) warnings.push(`${d.name}: promovare + retrogradare (${d.promotionSlots + d.relegationSlots}) depășesc numărul de echipe (${n}).`);
  }

  // Movement balance between neighbouring tiers: keeps division sizes stable.
  for (const d of divisions) {
    const below = divisions.find(x => x.countryCode === d.countryCode && x.tier === d.tier + 1);
    if (below && d.relegationSlots !== below.promotionSlots) {
      warnings.push(`${d.name} retrogradează ${d.relegationSlots}, dar ${below.name} promovează ${below.promotionSlots} — numărul de echipe din cele două divizii se va schimba.`);
    }
  }

  const unassigned = await client.team.count({
    where: { OR: [{ divisionId: null }, { division: { active: false } }] },
  });
  if (unassigned) warnings.push(`${unassigned} echipe nu sunt în nicio divizie activă — nu vor juca sezonul următor.`);

  return { errors, warnings, divisions };
}

/** Everything the admin Pyramid page needs, in one call. */
async function getOverview() {
  const season = await currentSeason();
  const { errors, warnings, divisions: activeDivisions } = await validatePyramid();
  const inactive = await prisma.division.findMany({
    where: { active: false },
    include: { teams: { select: TEAM_SELECT } },
    orderBy: [{ countryCode: "asc" }, { tier: "asc" }],
  });
  const unassignedTeams = await prisma.team.findMany({
    where: { OR: [{ divisionId: null }, { division: { active: false } }] },
    select: TEAM_SELECT,
    orderBy: { name: "asc" },
  });

  // Last closed season's outcome per club (movement + qualification), shown as badges.
  const lastClosedNumber = season.status === "OFF_SEASON" ? season.number : season.number - 1;
  const records = lastClosedNumber > 0
    ? await prisma.teamSeasonRecord.findMany({
        where: { seasonNumber: lastClosedNumber },
        select: { teamId: true, finalPosition: true, leagueName: true, movement: true, qualification: true },
      })
    : [];
  const recordByTeam = Object.fromEntries(records.map(r => [r.teamId, r]));

  const shapeTeam = (t) => ({
    id: t.id, name: t.name, city: t.city, colorHex: t.colorHex, colorHex2: t.colorHex2, logoUrl: t.logoUrl,
    divisionId: t.divisionId, players: t._count.players, last: recordByTeam[t.id] || null,
  });
  const shapeDivision = (d) => ({
    ...d, teams: d.teams.map(shapeTeam).sort((a, b) => (a.last?.finalPosition ?? 99) - (b.last?.finalPosition ?? 99) || a.name.localeCompare(b.name)),
  });

  const divisions = [...activeDivisions, ...inactive].map(shapeDivision);
  const countries = [];
  for (const d of divisions) {
    let c = countries.find(x => x.countryCode === d.countryCode);
    if (!c) countries.push(c = { countryCode: d.countryCode, countryName: d.countryName, flag: d.flag, divisions: [] });
    if (!c.countryName && d.countryName) c.countryName = d.countryName;
    if (!c.flag && d.flag) c.flag = d.flag;
    c.divisions.push(d);
  }
  for (const c of countries) c.divisions.sort((a, b) => a.tier - b.tier);

  return {
    season: { id: season.id, number: season.number, status: season.status },
    editable: season.status === "OFF_SEASON",
    countries,
    unassignedTeams: unassignedTeams.map(shapeTeam),
    errors, warnings,
  };
}

// ---------------------------------------------------------------------------
// Divisions
// ---------------------------------------------------------------------------

const INT_FIELDS = {
  tier: [1, 20], promotionSlots: [0, 50], relegationSlots: [0, 50],
  qualifyChampionsSlots: [0, 32], qualifyInternationalSlots: [0, 32],
  matchDayStartHour: [0, 23], matchDayEndHour: [0, 23], daysBetweenRounds: [1, 14],
  prizePercent: [0, 200],
};

/** Default prize share of a new division, by tier (admin can change it). */
function defaultPrizePercent(tier) {
  return { 1: 100, 2: 60, 3: 40 }[tier] ?? 25;
}

/** Validated Division fields from an admin request body (only those present). */
function divisionData(body, { requireAll = false } = {}) {
  const data = {};
  if (body.name !== undefined || requireAll) {
    const name = String(body.name || "").trim();
    if (!name) throw httpError(400, "Numele diviziei este obligatoriu.");
    data.name = name;
  }
  if (body.countryCode !== undefined || requireAll) {
    const cc = normalizeCode(body.countryCode);
    if (!cc || !/^[A-Z0-9_-]{2,12}$/.test(cc)) throw httpError(400, "Codul țării trebuie să aibă 2-12 caractere (ex. RO).");
    data.countryCode = cc;
  }
  if (body.countryName !== undefined) data.countryName = String(body.countryName || "").trim() || null;
  if (body.flag !== undefined) {
    const flag = normalizeCode(body.flag);
    if (flag && flag.length !== 2) throw httpError(400, "Steagul trebuie să fie un cod de țară din 2 litere sau gol.");
    data.flag = flag;
  }
  for (const [key, [min, max]] of Object.entries(INT_FIELDS)) {
    if (body[key] === undefined || body[key] === null || body[key] === "") continue;
    const v = Number(body[key]);
    if (!Number.isInteger(v) || v < min || v > max) throw httpError(400, `Valoare invalidă pentru ${key} (${min}-${max}).`);
    data[key] = v;
  }
  if (body.doubleRoundRobin !== undefined) data.doubleRoundRobin = !!body.doubleRoundRobin;
  if (body.active !== undefined) data.active = !!body.active;
  if (data.matchDayStartHour !== undefined && data.matchDayEndHour !== undefined && data.matchDayEndHour <= data.matchDayStartHour) {
    throw httpError(400, "Ora de sfârșit a meciurilor trebuie să fie după ora de start.");
  }
  return data;
}

function uniqueTierError(err) {
  if (err.code === "P2002") return httpError(409, "Există deja o divizie cu acest nivel în această țară.");
  return err;
}

async function createDivision(body) {
  await assertEditable();
  const data = divisionData(body, { requireAll: true });
  if (data.flag === undefined && /^[A-Z]{2}$/.test(data.countryCode)) data.flag = data.countryCode;
  // New countries inherit sensible defaults from the game settings.
  const settings = await require("./settingsService").getGameSettings();
  const defaults = {
    tier: 1,
    matchDayStartHour: settings.defaultMatchDayStartHour, matchDayEndHour: settings.defaultMatchDayEndHour,
    daysBetweenRounds: settings.defaultDaysBetweenRounds, doubleRoundRobin: settings.defaultDoubleRoundRobin,
  };
  defaults.prizePercent = defaultPrizePercent(data.tier ?? defaults.tier);
  try {
    return await prisma.division.create({ data: { ...defaults, ...data } });
  } catch (err) { throw uniqueTierError(err); }
}

async function updateDivision(id, body) {
  await assertEditable();
  const existing = await prisma.division.findUnique({ where: { id } });
  if (!existing) throw httpError(404, "Divizia nu există.");
  const data = divisionData(body);
  const start = data.matchDayStartHour ?? existing.matchDayStartHour;
  const end = data.matchDayEndHour ?? existing.matchDayEndHour;
  if (end <= start) throw httpError(400, "Ora de sfârșit a meciurilor trebuie să fie după ora de start.");
  try {
    return await prisma.division.update({ where: { id }, data });
  } catch (err) { throw uniqueTierError(err); }
}

/**
 * Deletes a division that never had a season (no League edition) — its clubs
 * become unassigned. One with history can only be deactivated (active=false).
 */
async function deleteDivision(id) {
  await assertEditable();
  const division = await prisma.division.findUnique({ where: { id }, include: { _count: { select: { leagues: true } } } });
  if (!division) throw httpError(404, "Divizia nu există.");
  if (division._count.leagues > 0) {
    throw httpError(409, "Divizia are sezoane jucate și nu poate fi ștearsă — dezactiveaz-o în schimb.");
  }
  await prisma.$transaction([
    prisma.team.updateMany({ where: { divisionId: id }, data: { divisionId: null } }),
    prisma.division.delete({ where: { id } }),
  ]);
  return { success: true };
}

// ---------------------------------------------------------------------------
// Clubs
// ---------------------------------------------------------------------------

/** Moves a club to another division for next season (null = out of the pyramid). */
async function moveTeam(teamId, divisionId) {
  await assertEditable();
  const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true } });
  if (!team) throw httpError(404, "Echipa nu există.");
  if (divisionId) {
    const division = await prisma.division.findUnique({ where: { id: divisionId }, select: { id: true } });
    if (!division) throw httpError(404, "Divizia nu există.");
  }
  return prisma.team.update({ where: { id: teamId }, data: { divisionId: divisionId || null }, select: { id: true, name: true, divisionId: true } });
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * Creates clubs straight into a division (no league until the season starts).
 * `teams` = [{ name, city?, colorHex?, colorHex2? }]. Squads are empty — fill
 * them with bots (Admin → Boți → Completează echipele).
 */
async function createTeams(divisionId, teams) {
  await assertEditable();
  const division = await prisma.division.findUnique({ where: { id: divisionId }, select: { id: true } });
  if (!division) throw httpError(404, "Divizia nu există.");
  const list = (Array.isArray(teams) ? teams : []).map(t => ({
    name: String(t?.name || "").trim(),
    city: String(t?.city || "").trim() || null,
    colorHex: HEX_COLOR.test(t?.colorHex || "") ? t.colorHex : "#1F6F4A",
    colorHex2: HEX_COLOR.test(t?.colorHex2 || "") ? t.colorHex2 : null,
  })).filter(t => t.name);
  if (!list.length) throw httpError(400, "Adaugă cel puțin o echipă (numele este obligatoriu).");
  if (list.length > 40) throw httpError(400, "Maximum 40 de echipe odată.");
  const names = list.map(t => t.name.toLowerCase());
  if (new Set(names).size !== names.length) throw httpError(400, "Există nume duplicate în listă.");
  const clash = await prisma.team.findFirst({ where: { name: { in: list.map(t => t.name), mode: "insensitive" } }, select: { name: true } });
  if (clash) throw httpError(409, `Există deja o echipă numită „${clash.name}”.`);

  return prisma.$transaction(list.map(t => prisma.team.create({
    data: { ...t, divisionId, leagueId: null },
    select: { id: true, name: true, divisionId: true },
  })));
}

module.exports = {
  normalizeCode, freeTopTierCountryCode, createDivisionForLeague, divisionIdOfLeague, countryDisplayName,
  assertEditable, validatePyramid, getOverview,
  createDivision, updateDivision, deleteDivision, moveTeam, createTeams,
};
