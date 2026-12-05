const prisma = require("../config/db");

const SETTINGS_ID = 1;

const EDITABLE_FIELDS = [
  "leagueWinnerTeamPrize", "championsQualifyTeamPrize", "internationalQualifyTeamPrize",
  "leagueWinnerPlayerBonus", "leaguePlayerMaxCash", "leaguePlayerMinCash",
  "cupWinnerTeamPrize", "cupFinalistTeamPrize", "cupSemifinalistTeamPrize", "cupQuarterfinalistTeamPrize",
  "cupWinnerPlayerBonus", "cupFinalistPlayerPrize", "cupSemifinalistPlayerPrize", "cupQuarterfinalistPlayerPrize",
  "championsCupWinnerTeamPrize", "championsCupWinnerPlayerBonus",
  "internationalCupWinnerTeamPrize", "internationalCupWinnerPlayerBonus",
  "nationalSupercupWinnerTeamPrize", "nationalSupercupWinnerPlayerBonus",
  "internationalSupercupWinnerTeamPrize", "internationalSupercupWinnerPlayerBonus",
  "supercupDay", "nationalCupStartRound", "continentalCupStartRound",
  "cupMatchDayStartHour", "cupMatchDayEndHour",
  "defaultMatchDayStartHour", "defaultMatchDayEndHour", "defaultDaysBetweenRounds", "defaultDoubleRoundRobin",
  "defaultQualifyChampionsSlots", "defaultQualifyInternationalSlots", "liveMatchMinutes",
  "dailyGiftBaseCash", "dailyGiftCashPerLevel", "betStakeBase", "betStakePerLevel",
];

// Integer fields must stay whole, non-negative numbers.
const INT_FIELDS = EDITABLE_FIELDS.filter((k) => k !== "defaultDoubleRoundRobin");

/** Lazily creates the singleton GameSettings row (schema defaults) on first read. */
async function getGameSettings() {
  const existing = await prisma.gameSettings.findUnique({ where: { id: SETTINGS_ID } });
  if (existing) return existing;
  return prisma.gameSettings.create({ data: { id: SETTINGS_ID } });
}

/** Partial update — only whitelisted fields are ever written. */
async function updateGameSettings(patch) {
  await getGameSettings(); // ensure the row exists before updating it
  const data = {};
  for (const key of EDITABLE_FIELDS) {
    if (patch[key] !== undefined) data[key] = patch[key];
  }
  for (const key of INT_FIELDS) {
    if (data[key] === undefined) continue;
    const n = Math.round(Number(data[key]));
    if (!Number.isFinite(n) || n < 0) {
      throw Object.assign(new Error(`Valoare invalidă pentru ${key}.`), { status: 400 });
    }
    data[key] = n;
  }
  // A prediction must always cost something.
  if (data.betStakeBase !== undefined || data.betStakePerLevel !== undefined) {
    const cur = await getGameSettings();
    const base = data.betStakeBase ?? cur.betStakeBase;
    const per = data.betStakePerLevel ?? cur.betStakePerLevel;
    if (base + per < 1) throw Object.assign(new Error("Miza trebuie să fie cel puțin 1 cash la nivelul 1."), { status: 400 });
  }
  if (data.liveMatchMinutes !== undefined) {
    // 0 = instant results; otherwise a 3..60 minute broadcast window.
    const m = Math.round(Number(data.liveMatchMinutes)) || 0;
    data.liveMatchMinutes = m <= 0 ? 0 : Math.max(3, Math.min(60, m));
  }
  return prisma.gameSettings.update({ where: { id: SETTINGS_ID }, data });
}

module.exports = { getGameSettings, updateGameSettings, EDITABLE_FIELDS };
