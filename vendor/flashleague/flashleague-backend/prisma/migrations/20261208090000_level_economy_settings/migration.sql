-- Level-scaled economy, editable from the admin Settings page.
-- Defaults reproduce the previously hard-coded formulas exactly:
--   daily gift cash = 20 + level * 5      prediction stake = max(1, level) * 10
ALTER TABLE "GameSettings" ADD COLUMN "dailyGiftBaseCash" INTEGER NOT NULL DEFAULT 20;
ALTER TABLE "GameSettings" ADD COLUMN "dailyGiftCashPerLevel" INTEGER NOT NULL DEFAULT 5;
ALTER TABLE "GameSettings" ADD COLUMN "betStakeBase" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "GameSettings" ADD COLUMN "betStakePerLevel" INTEGER NOT NULL DEFAULT 10;
