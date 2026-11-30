-- Player card
ALTER TABLE "User" ADD COLUMN "shirtNumber" INTEGER;
ALTER TABLE "User" ADD COLUMN "shirtName" TEXT;

-- One holder per number per club (NULL team / NULL number are unrestricted).
CREATE UNIQUE INDEX "User_teamId_shirtNumber_key" ON "User"("teamId", "shirtNumber")
  WHERE "teamId" IS NOT NULL AND "shirtNumber" IS NOT NULL;

-- Whatever path moves a player (transfer, join, admin, kick+join), keep the
-- number only if it is free at the new club.
CREATE OR REPLACE FUNCTION flashcup_shirt_number_on_team_change() RETURNS trigger AS $$
BEGIN
  IF NEW."teamId" IS DISTINCT FROM OLD."teamId" AND NEW."shirtNumber" IS NOT NULL AND NEW."teamId" IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM "User" u WHERE u."teamId" = NEW."teamId" AND u."shirtNumber" = NEW."shirtNumber" AND u."id" <> NEW."id") THEN
      NEW."shirtNumber" := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "User_shirt_number_team_change"
  BEFORE UPDATE OF "teamId" ON "User"
  FOR EACH ROW EXECUTE FUNCTION flashcup_shirt_number_on_team_change();

-- Match ratings
CREATE TABLE "MatchPlayerRating" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "position" TEXT,
    "rating" INTEGER NOT NULL,
    "goals" INTEGER NOT NULL DEFAULT 0,
    "assists" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MatchPlayerRating_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MatchPlayerRating_matchId_userId_key" ON "MatchPlayerRating"("matchId", "userId");
CREATE INDEX "MatchPlayerRating_userId_createdAt_idx" ON "MatchPlayerRating"("userId", "createdAt");
ALTER TABLE "MatchPlayerRating" ADD CONSTRAINT "MatchPlayerRating_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MatchPlayerRating" ADD CONSTRAINT "MatchPlayerRating_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
