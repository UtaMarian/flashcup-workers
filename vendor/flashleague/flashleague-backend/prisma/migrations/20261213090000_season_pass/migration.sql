-- Season Pass: a free reward track per season (services/seasonPassService.js).
-- AlterTable
ALTER TABLE "GameSettings" ADD COLUMN     "seasonPassLevelsJson" TEXT;

-- CreateTable
CREATE TABLE "SeasonPass" (
    "id" TEXT NOT NULL,
    "seasonId" TEXT NOT NULL,
    "seasonNumber" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "levelsJson" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "SeasonPass_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeasonPassProgress" (
    "id" TEXT NOT NULL,
    "passId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 0,
    "dayKey" TEXT,
    "dayPoints" INTEGER NOT NULL DEFAULT 0,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SeasonPassProgress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeasonPassClaim" (
    "id" TEXT NOT NULL,
    "progressId" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "cash" INTEGER NOT NULL DEFAULT 0,
    "tokens" INTEGER NOT NULL DEFAULT 0,
    "energy" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SeasonPassClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeasonPassPointLog" (
    "id" TEXT NOT NULL,
    "passId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "refKey" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "dayKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SeasonPassPointLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SeasonPass_seasonId_key" ON "SeasonPass"("seasonId");

-- CreateIndex
CREATE UNIQUE INDEX "SeasonPass_seasonNumber_key" ON "SeasonPass"("seasonNumber");

-- CreateIndex
CREATE INDEX "SeasonPassProgress_userId_idx" ON "SeasonPassProgress"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "SeasonPassProgress_passId_userId_key" ON "SeasonPassProgress"("passId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "SeasonPassClaim_progressId_level_key" ON "SeasonPassClaim"("progressId", "level");

-- CreateIndex
CREATE INDEX "SeasonPassPointLog_userId_createdAt_idx" ON "SeasonPassPointLog"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SeasonPassPointLog_passId_userId_source_refKey_key" ON "SeasonPassPointLog"("passId", "userId", "source", "refKey");

-- AddForeignKey
ALTER TABLE "SeasonPass" ADD CONSTRAINT "SeasonPass_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeasonPassProgress" ADD CONSTRAINT "SeasonPassProgress_passId_fkey" FOREIGN KEY ("passId") REFERENCES "SeasonPass"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeasonPassProgress" ADD CONSTRAINT "SeasonPassProgress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeasonPassClaim" ADD CONSTRAINT "SeasonPassClaim_progressId_fkey" FOREIGN KEY ("progressId") REFERENCES "SeasonPassProgress"("id") ON DELETE CASCADE ON UPDATE CASCADE;

