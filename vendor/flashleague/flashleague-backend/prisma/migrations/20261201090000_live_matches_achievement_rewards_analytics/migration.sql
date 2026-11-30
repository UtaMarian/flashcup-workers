-- AlterTable
ALTER TABLE "Achievement" ADD COLUMN     "rewardClaimedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "GameSettings" ADD COLUMN     "liveMatchMinutes" INTEGER NOT NULL DEFAULT 15;

-- AlterTable
ALTER TABLE "Match" ADD COLUMN     "liveEndsAt" TIMESTAMP(3),
ADD COLUMN     "liveStartedAt" TIMESTAMP(3),
ADD COLUMN     "liveStateJson" TEXT;

-- CreateTable
CREATE TABLE "MatchChant" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "segment" INTEGER NOT NULL,
    "slot" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MatchChant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchChatMessage" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "teamId" TEXT,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MatchChatMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserActivityDay" (
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,

    CONSTRAINT "UserActivityDay_pkey" PRIMARY KEY ("userId","day")
);

-- CreateTable
CREATE TABLE "FeatureUsageDay" (
    "day" DATE NOT NULL,
    "feature" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "FeatureUsageDay_pkey" PRIMARY KEY ("day","feature")
);

-- CreateTable
CREATE TABLE "EconomyDay" (
    "day" DATE NOT NULL,
    "currency" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "amount" BIGINT NOT NULL DEFAULT 0,
    "events" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "EconomyDay_pkey" PRIMARY KEY ("day","currency","reason")
);

-- CreateIndex
CREATE INDEX "MatchChant_matchId_segment_teamId_idx" ON "MatchChant"("matchId", "segment", "teamId");

-- CreateIndex
CREATE INDEX "MatchChant_matchId_userId_idx" ON "MatchChant"("matchId", "userId");

-- CreateIndex
CREATE INDEX "MatchChant_userId_idx" ON "MatchChant"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "MatchChant_matchId_userId_slot_key" ON "MatchChant"("matchId", "userId", "slot");

-- CreateIndex
CREATE INDEX "MatchChatMessage_matchId_createdAt_idx" ON "MatchChatMessage"("matchId", "createdAt");

-- CreateIndex
CREATE INDEX "MatchChatMessage_userId_idx" ON "MatchChatMessage"("userId");

-- CreateIndex
CREATE INDEX "UserActivityDay_day_idx" ON "UserActivityDay"("day");

-- AddForeignKey
ALTER TABLE "MatchChant" ADD CONSTRAINT "MatchChant_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchChant" ADD CONSTRAINT "MatchChant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchChatMessage" ADD CONSTRAINT "MatchChatMessage_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchChatMessage" ADD CONSTRAINT "MatchChatMessage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserActivityDay" ADD CONSTRAINT "UserActivityDay_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill: one activity day per real user for every day we already have
-- evidence of them being active, so the dashboard has history from day one.
INSERT INTO "UserActivityDay" ("userId", "day")
SELECT DISTINCT a."userId", a."at"::date FROM (
  SELECT "id" AS "userId", "registeredAt" AS "at" FROM "User"
  UNION ALL SELECT "id", "lastLoginAt" FROM "User" WHERE "lastLoginAt" IS NOT NULL
  UNION ALL SELECT "authorId", "createdAt" FROM "Choreography"
  UNION ALL SELECT "userId", "createdAt" FROM "Prediction"
  UNION ALL SELECT "authorId", "createdAt" FROM "Post" WHERE "authorId" IS NOT NULL
  UNION ALL SELECT "senderId", "createdAt" FROM "DirectMessage"
) a
JOIN "User" u ON u."id" = a."userId" AND u."isBot" = false
ON CONFLICT DO NOTHING;
