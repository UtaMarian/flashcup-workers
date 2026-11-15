// Each entry is [attackFactor, defenseFactor] — attackFactor scales the
// team's own expected goals, defenseFactor scales how many they concede
// (applied to the opponent's expected goals). See matchSim.js.
const STYLE_MODS = {
  ECHILIBRAT: [1, 1],
  OFENSIV: [1.15, 1.10],
  DEFENSIV: [0.88, 0.85],
  POSESIE: [1.05, 0.95],
  CONTRAATAC: [1.05, 1.0],
};

const MARKING_MODS = {
  ZONAL: [1, 1],
  OM_LA_OM: [0.97, 0.92],
};

const PRESSING_MODS = {
  SCAZUT: [0.95, 0.90],
  MEDIU: [1, 1],
  RIDICAT: [1.06, 1.08],
};

/** Combines style + marking + pressing into a single { attackMod, defenseMod } pair. */
function tacticModifiers({ style, marking, pressing } = {}) {
  const [sa, sd] = STYLE_MODS[style] || STYLE_MODS.ECHILIBRAT;
  const [ma, md] = MARKING_MODS[marking] || MARKING_MODS.ZONAL;
  const [pa, pd] = PRESSING_MODS[pressing] || PRESSING_MODS.MEDIU;
  return { attackMod: sa * ma * pa, defenseMod: sd * md * pd };
}

/* ---------------------------------------------------------
   MATCHUPS — what the modifiers above can't express: a setup is
   only good or bad *against* something. Kept in sync with the
   scouting hints in frontend/src/ui.jsx (TACTIC_STYLE_BEATS …).
--------------------------------------------------------- */

// Style cycle: each style has one it beats and one that beats it.
// ECHILIBRAT sits outside the cycle — never countered, never countering.
//   CONTRAATAC > OFENSIV   (space left behind a high line)
//   OFENSIV    > POSESIE   (direct play overruns a slow build-up)
//   POSESIE    > DEFENSIV  (patience pulls a deep block apart)
//   DEFENSIV   > CONTRAATAC (no space to break into)
const STYLE_BEATS = { CONTRAATAC: "OFENSIV", OFENSIV: "POSESIE", POSESIE: "DEFENSIV", DEFENSIV: "CONTRAATAC" };
const STYLE_COUNTER_BONUS = 1.08;   // the countering side's attack
const STYLE_COUNTER_PENALTY = 0.94; // the countered side's attack

// The opponent's pressing / marking, as a factor on *my* attack given *my* style.
const PRESSING_VS_STYLE = {
  RIDICAT: { POSESIE: 0.93, CONTRAATAC: 1.07 }, // a high press smothers possession, but is played through on the break
  SCAZUT: { CONTRAATAC: 0.95, POSESIE: 1.05 },  // sitting off denies the break, but invites possession on
};
const MARKING_VS_STYLE = {
  OM_LA_OM: { CONTRAATAC: 0.96, POSESIE: 1.04 }, // man-marking tracks runners, but gets dragged out of shape
};

/**
 * Factor on `own`'s expected goals from how the two setups interact
 * (1 = no interaction). Either side may be null — a team without a saved
 * lineup plays a neutral, unreadable game.
 */
function matchupAttackMod(own, opp) {
  if (!own || !opp) return 1;
  let mod = 1;
  if (STYLE_BEATS[own.style] === opp.style) mod *= STYLE_COUNTER_BONUS;
  if (STYLE_BEATS[opp.style] === own.style) mod *= STYLE_COUNTER_PENALTY;
  mod *= PRESSING_VS_STYLE[opp.pressing]?.[own.style] ?? 1;
  mod *= MARKING_VS_STYLE[opp.marking]?.[own.style] ?? 1;
  return mod;
}

module.exports = {
  STYLE_MODS, MARKING_MODS, PRESSING_MODS, tacticModifiers,
  STYLE_BEATS, PRESSING_VS_STYLE, MARKING_VS_STYLE, matchupAttackMod,
};
