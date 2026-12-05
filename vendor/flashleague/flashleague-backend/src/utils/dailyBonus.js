/**
 * Daily-bonus economy helper.
 *
 * The cron job that actually grants the daily bonus now lives in the separate
 * `flashcup-workers` repo. This module keeps the pure payout formula in the
 * backend because the shop's "daily gift" endpoint
 * (players.controller.js -> dailyGiftState) needs to preview the amount.
 */

// Defaults match the GameSettings schema defaults; admins can change both
// from Admin -> Setări -> "Economie pe nivel".
const DAILY_DEFAULTS = { dailyGiftBaseCash: 20, dailyGiftCashPerLevel: 5 };

/** Daily cash grant scales with level; the token grant is flat for everyone. */
function dailyCashForLevel(level, settings = DAILY_DEFAULTS) {
  const base = settings.dailyGiftBaseCash ?? DAILY_DEFAULTS.dailyGiftBaseCash;
  const per = settings.dailyGiftCashPerLevel ?? DAILY_DEFAULTS.dailyGiftCashPerLevel;
  return base + (level || 0) * per;
}

module.exports = { dailyCashForLevel, DAILY_DEFAULTS };
