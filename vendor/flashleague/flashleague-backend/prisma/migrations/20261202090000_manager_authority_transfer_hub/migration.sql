-- Manager authority
ALTER TABLE "Team" ADD COLUMN "managerAuthority" INTEGER NOT NULL DEFAULT 50;
ALTER TABLE "ManagerPoll" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'ELECTION';

CREATE TABLE "ManagerAuthorityLog" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "managerId" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "value" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "label" TEXT,
    "matchId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ManagerAuthorityLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ManagerAuthorityLog_teamId_createdAt_idx" ON "ManagerAuthorityLog"("teamId", "createdAt");
ALTER TABLE "ManagerAuthorityLog" ADD CONSTRAINT "ManagerAuthorityLog_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Transfer shortlist
CREATE TABLE "TransferShortlist" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "addedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TransferShortlist_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TransferShortlist_teamId_playerId_key" ON "TransferShortlist"("teamId", "playerId");
CREATE INDEX "TransferShortlist_playerId_idx" ON "TransferShortlist"("playerId");
ALTER TABLE "TransferShortlist" ADD CONSTRAINT "TransferShortlist_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TransferShortlist" ADD CONSTRAINT "TransferShortlist_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Offer expiry sweep (PENDING offers older than 72h)
CREATE INDEX "TransferOffer_status_createdAt_idx" ON "TransferOffer"("status", "createdAt");
