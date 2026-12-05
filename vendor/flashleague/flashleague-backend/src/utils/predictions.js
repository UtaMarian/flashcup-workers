// Defaults match the GameSettings schema defaults; admins can change both
// from Admin -> Setări -> "Economie pe nivel".
const STAKE_DEFAULTS = { betStakeBase: 0, betStakePerLevel: 10 };

/** Flat cash stake per prediction, scaled by level (GameSettings betStake*). */
function betAmountForLevel(level, settings = STAKE_DEFAULTS) {
  const base = settings.betStakeBase ?? STAKE_DEFAULTS.betStakeBase;
  const per = settings.betStakePerLevel ?? STAKE_DEFAULTS.betStakePerLevel;
  return Math.max(1, base + Math.max(1, level || 0) * per);
}

// Every 1 / X / 2 pick pays the same fixed price, whoever is favourite.
const FIXED_ODDS = 2;

// A SUPERBET prediction pays stake x superMultiplier in total (x10 by default),
// replacing the fixed price rather than stacking on it. It is stored as
// odds = 1 so the settlement formula `stake x odds x superMultiplier` — also
// used by the separately deployed workers — gives exactly stake x multiplier.
const SUPERBET_BASE_ODDS = 1;

/** The odds to lock onto a prediction, given its superMultiplier (null for a normal bet). */
function lockedOdds(superMultiplier) {
  return superMultiplier && superMultiplier > 1 ? SUPERBET_BASE_ODDS : FIXED_ODDS;
}

/**
 * Cash payout for a correctly guessed prediction — collected via
 * POST /:id/collect. `odds` is the decimal price locked in on the prediction;
 * null only on very old predictions, which paid the flat x2.
 */
function payoutForStake(stake, odds) {
  return Math.round(stake * (odds || FIXED_ODDS));
}

/** Truncates a date to local midnight — the boundary used to group matches into a "day". */
function truncateToDay(date) {
  const d = new Date(date);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

module.exports = { betAmountForLevel, payoutForStake, truncateToDay, lockedOdds, FIXED_ODDS, SUPERBET_BASE_ODDS };
