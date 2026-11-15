/* ---------------------------------------------------------
   TRAITS — one permanent specialisation picked at each level
   milestone (10 / 25 / 50). Stored on User.traitsJson as
   { "10": "POACHER", "25": "ENGINE", ... }.

   What each one does lives where it is applied:
     utils/matchSim.js      — everything on the pitch
     matches.controller.js  — ICON (choreography influence)
   Kept in sync with frontend/src/training/traits.js (labels).
--------------------------------------------------------- */

const TRAIT_TIERS = {
  10: ["POACHER", "PLAYMAKER", "ROCK"],
  25: ["SPEEDSTER", "ENGINE", "FAIR_PLAY"],
  50: ["TALISMAN", "WALL", "ICON"],
};

// The first pick in a tier is free; changing it later costs tokens.
const TRAIT_RESPEC_TOKENS = 20;

/** { "10": "POACHER", ... } from the stored JSON — {} when unset / malformed. */
function parseTraits(json) {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json);
    const out = {};
    for (const tier of Object.keys(TRAIT_TIERS)) {
      if (TRAIT_TIERS[tier].includes(parsed[tier])) out[tier] = parsed[tier];
    }
    return out;
  } catch {
    return {};
  }
}

/** The flat list of trait keys a player has — the shape the simulator reads. */
function traitList(json) {
  return Object.values(parseTraits(json));
}

module.exports = { TRAIT_TIERS, TRAIT_RESPEC_TOKENS, parseTraits, traitList };
