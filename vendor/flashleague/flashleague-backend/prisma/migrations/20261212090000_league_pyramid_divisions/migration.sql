-- League pyramid, step 0: permanent Division rows (country + tier) behind the
-- per-season League editions. Existing data is backfilled so nothing changes
-- in behaviour: every championship becomes a tier-1 division with no
-- promotion/relegation and the qualification slots it already had.

-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "divisionId" TEXT;

-- AlterTable
ALTER TABLE "League" ADD COLUMN     "countryCode" TEXT,
ADD COLUMN     "divisionId" TEXT;

-- AlterTable
ALTER TABLE "TeamSeasonRecord" ADD COLUMN     "divisionId" TEXT,
ADD COLUMN     "movement" TEXT,
ADD COLUMN     "qualification" TEXT,
ADD COLUMN     "tier" INTEGER;

-- AlterTable
ALTER TABLE "SeasonArchive" ADD COLUMN     "countryCode" TEXT,
ADD COLUMN     "tier" INTEGER;

-- CreateTable
CREATE TABLE "Division" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "countryCode" TEXT NOT NULL,
    "countryName" TEXT,
    "flag" TEXT,
    "tier" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "promotionSlots" INTEGER NOT NULL DEFAULT 0,
    "relegationSlots" INTEGER NOT NULL DEFAULT 0,
    "qualifyChampionsSlots" INTEGER NOT NULL DEFAULT 0,
    "qualifyInternationalSlots" INTEGER NOT NULL DEFAULT 0,
    "matchDayStartHour" INTEGER NOT NULL DEFAULT 16,
    "matchDayEndHour" INTEGER NOT NULL DEFAULT 22,
    "daysBetweenRounds" INTEGER NOT NULL DEFAULT 1,
    "doubleRoundRobin" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Division_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Division_countryCode_tier_key" ON "Division"("countryCode", "tier");

-- CreateIndex
CREATE INDEX "Team_divisionId_idx" ON "Team"("divisionId");

-- CreateIndex
CREATE INDEX "League_divisionId_idx" ON "League"("divisionId");

-- CreateIndex
CREATE INDEX "League_seasonId_countryCode_idx" ON "League"("seasonId", "countryCode");

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_divisionId_fkey" FOREIGN KEY ("divisionId") REFERENCES "Division"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "League" ADD CONSTRAINT "League_divisionId_fkey" FOREIGN KEY ("divisionId") REFERENCES "Division"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Backfill
-- ---------------------------------------------------------------------------

-- One tier-1 Division per championship name (a LIGA keeps its name from one
-- season to the next — seasonService.continueLeagueToNewSeason). Settings come
-- from that championship's most recent edition. A division is active when that
-- edition belongs to the current ACTIVE season. countryCode is the flag when
-- exactly one active championship uses it; otherwise (no flag, "INT", a flag
-- shared by two championships, or a retired championship) a placeholder
-- "LIGA<n>" the admin can rename in the off-season.
WITH latest AS (
  SELECT DISTINCT ON (l."name") l.*
  FROM "League" l
  WHERE l."type" = 'LIGA'
  ORDER BY l."name", l."seasonNumber" DESC NULLS LAST, l."createdAt" DESC
),
cur AS (
  SELECT "id" FROM "Season" WHERE "status" = 'ACTIVE' ORDER BY "number" DESC LIMIT 1
),
flagged AS (
  SELECT latest.*,
    (latest."seasonId" IS NOT NULL AND latest."seasonId" = (SELECT "id" FROM cur)
      AND latest."status" IN ('ACTIVE', 'DRAFT')) AS is_active,
    ROW_NUMBER() OVER (ORDER BY latest."createdAt", latest."id") AS rn
  FROM latest
),
numbered AS (
  SELECT flagged.*,
    COUNT(*) OVER (PARTITION BY upper(flagged."flag"), flagged.is_active) AS flag_uses
  FROM flagged
)
INSERT INTO "Division" (
  "id", "name", "countryCode", "flag", "tier", "active",
  "promotionSlots", "relegationSlots", "qualifyChampionsSlots", "qualifyInternationalSlots",
  "matchDayStartHour", "matchDayEndHour", "daysBetweenRounds", "doubleRoundRobin", "updatedAt"
)
SELECT
  'div_' || md5(n."name"),
  n."name",
  CASE
    WHEN n.is_active AND n."flag" IS NOT NULL AND upper(n."flag") <> 'INT' AND n.flag_uses = 1 THEN upper(n."flag")
    ELSE 'LIGA' || n.rn
  END,
  n."flag",
  1,
  n.is_active,
  0, 0, n."qualifyChampionsSlots", n."qualifyInternationalSlots",
  n."matchDayStartHour", n."matchDayEndHour", n."daysBetweenRounds", n."doubleRoundRobin",
  CURRENT_TIMESTAMP
FROM numbered n;

-- Every LIGA edition (past and current) → its division + country.
UPDATE "League" l
SET "divisionId" = d."id", "countryCode" = d."countryCode"
FROM "Division" d
WHERE l."type" = 'LIGA' AND l."name" = d."name";

-- National cup / supercup → the country of their championship.
UPDATE "League" c
SET "countryCode" = p."countryCode"
FROM "League" p
WHERE c."parentLeagueId" = p."id" AND c."type" IN ('CUPA_INTERNA', 'SUPERCUPA_NATIONALA');

-- Clubs → the division of their current championship.
UPDATE "Team" t
SET "divisionId" = l."divisionId"
FROM "League" l
WHERE t."leagueId" = l."id" AND l."type" = 'LIGA';

-- History: everything played so far was top flight.
UPDATE "TeamSeasonRecord" r
SET "divisionId" = l."divisionId", "tier" = 1
FROM "League" l
WHERE r."leagueId" = l."id" AND l."type" = 'LIGA';

UPDATE "SeasonArchive" a
SET "tier" = 1, "countryCode" = l."countryCode"
FROM "League" l
WHERE a."leagueId" = l."id" AND a."leagueType" = 'LIGA';
