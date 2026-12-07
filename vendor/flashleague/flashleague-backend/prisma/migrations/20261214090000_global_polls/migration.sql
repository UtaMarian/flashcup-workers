-- General polls (Admin → Sondaje): one vote per player, see controllers/polls.controller.js.
-- CreateTable
CREATE TABLE "GlobalPoll" (
    "id" TEXT NOT NULL,
    "authorId" TEXT,
    "question" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "closesAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GlobalPoll_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GlobalPollOption" (
    "id" TEXT NOT NULL,
    "pollId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "GlobalPollOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GlobalPollVote" (
    "id" TEXT NOT NULL,
    "pollId" TEXT NOT NULL,
    "optionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GlobalPollVote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GlobalPoll_active_createdAt_idx" ON "GlobalPoll"("active", "createdAt");

-- CreateIndex
CREATE INDEX "GlobalPollOption_pollId_idx" ON "GlobalPollOption"("pollId");

-- CreateIndex
CREATE INDEX "GlobalPollVote_optionId_idx" ON "GlobalPollVote"("optionId");

-- CreateIndex
CREATE UNIQUE INDEX "GlobalPollVote_pollId_userId_key" ON "GlobalPollVote"("pollId", "userId");

-- AddForeignKey
ALTER TABLE "GlobalPoll" ADD CONSTRAINT "GlobalPoll_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GlobalPollOption" ADD CONSTRAINT "GlobalPollOption_pollId_fkey" FOREIGN KEY ("pollId") REFERENCES "GlobalPoll"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GlobalPollVote" ADD CONSTRAINT "GlobalPollVote_pollId_fkey" FOREIGN KEY ("pollId") REFERENCES "GlobalPoll"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GlobalPollVote" ADD CONSTRAINT "GlobalPollVote_optionId_fkey" FOREIGN KEY ("optionId") REFERENCES "GlobalPollOption"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GlobalPollVote" ADD CONSTRAINT "GlobalPollVote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

