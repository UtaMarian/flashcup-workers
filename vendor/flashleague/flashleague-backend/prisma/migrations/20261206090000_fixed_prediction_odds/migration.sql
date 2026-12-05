-- Fixed prediction odds (data-only migration, no schema change).
--
-- Every still-open (PENDING) prediction is re-priced to the new fixed rate:
--   * normal pick:  odds = 2                       -> payout = stake x 2
--   * SUPERBET:     odds = 1, superMultiplier kept -> payout = stake x superMultiplier (x10)
-- Settled predictions (WON / LOST, collected or not) keep their odds and
-- payout untouched.
UPDATE "Prediction"
SET "odds" = CASE WHEN COALESCE("superMultiplier", 1) > 1 THEN 1 ELSE 2 END
WHERE "outcome" = 'PENDING';
