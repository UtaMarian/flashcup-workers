/** Flat cash stake per prediction, scaled by level. Kept in sync with frontend/src/ui.jsx. */
function betAmountForLevel(level) {
  return Math.max(1, level) * 10;
}

const LEGACY_ODDS = 2; // predictions placed before per-outcome odds existed

/**
 * Cash payout for a correctly guessed prediction — collected via
 * POST /:id/collect. `odds` is the decimal price locked in on the prediction.
 */
function payoutForStake(stake, odds) {
  return Math.round(stake * (odds || LEGACY_ODDS));
}

/** Truncates a date to local midnight — the boundary used to group matches into a "day". */
function truncateToDay(date) {
  const d = new Date(date);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

module.exports = { betAmountForLevel, payoutForStake, truncateToDay };
