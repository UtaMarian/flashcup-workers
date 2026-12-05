-- "Collect your winnings" notifications for predictions and prediction token rewards.

-- AlterTable
ALTER TABLE "Prediction" ADD COLUMN "collectNotifiedAt" TIMESTAMP(3),
ADD COLUMN "collectRemindedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PredictionReward" ADD COLUMN "collectNotifiedAt" TIMESTAMP(3),
ADD COLUMN "collectRemindedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Prediction_outcome_collectedAt_idx" ON "Prediction"("outcome", "collectedAt");

-- CreateIndex
CREATE INDEX "PredictionReward_collectedAt_idx" ON "PredictionReward"("collectedAt");
