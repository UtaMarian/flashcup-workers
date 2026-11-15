-- AlterTable
ALTER TABLE "Lineup" ADD COLUMN     "captainId" TEXT,
ADD COLUMN     "cornerTakerId" TEXT,
ADD COLUMN     "penaltyTakerId" TEXT;

-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "rivalTeamId" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "giftStreak" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "traitsJson" TEXT;

-- CreateTable
CREATE TABLE "MissionProgress" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),

    CONSTRAINT "MissionProgress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Achievement" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "unlockedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Achievement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MissionProgress_userId_period_idx" ON "MissionProgress"("userId", "period");

-- CreateIndex
CREATE UNIQUE INDEX "MissionProgress_userId_key_period_key" ON "MissionProgress"("userId", "key", "period");

-- CreateIndex
CREATE UNIQUE INDEX "Achievement_userId_key_key" ON "Achievement"("userId", "key");

-- AddForeignKey
ALTER TABLE "MissionProgress" ADD CONSTRAINT "MissionProgress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Achievement" ADD CONSTRAINT "Achievement_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

