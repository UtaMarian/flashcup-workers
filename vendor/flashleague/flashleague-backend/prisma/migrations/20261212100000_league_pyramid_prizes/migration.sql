-- League pyramid, step 2: per-division prize share + per-edition snapshot of
-- the division rules (tier, effective promotion / relegation, prize share).
ALTER TABLE "Division" ADD COLUMN "prizePercent" INTEGER NOT NULL DEFAULT 100;

ALTER TABLE "League" ADD COLUMN "tier" INTEGER;
ALTER TABLE "League" ADD COLUMN "promotionSlots" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "League" ADD COLUMN "relegationSlots" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "League" ADD COLUMN "prizePercent" INTEGER NOT NULL DEFAULT 100;

-- Existing championships are the editions of tier-1 divisions.
UPDATE "League" l SET "tier" = d."tier"
FROM "Division" d
WHERE l."divisionId" = d."id" AND l."type" = 'LIGA';

-- Editions of the season in progress (or just closed) get the snapshot their
-- division implies: prize share and effective promotion / relegation places
-- (none without an active division above / below, capped by the club count).
WITH ed AS (
  SELECT l."id", d."prizePercent",
         (SELECT COUNT(*) FROM "Team" t WHERE t."leagueId" = l."id") AS n,
         CASE WHEN EXISTS (SELECT 1 FROM "Division" a WHERE a."active" AND a."countryCode" = d."countryCode" AND a."tier" = d."tier" - 1)
              THEN d."promotionSlots" ELSE 0 END AS up,
         CASE WHEN EXISTS (SELECT 1 FROM "Division" b WHERE b."active" AND b."countryCode" = d."countryCode" AND b."tier" = d."tier" + 1)
              THEN d."relegationSlots" ELSE 0 END AS down
  FROM "League" l
  JOIN "Division" d ON d."id" = l."divisionId"
  JOIN "Season" s ON s."id" = l."seasonId"
  WHERE l."type" = 'LIGA' AND s."status" IN ('ACTIVE', 'OFF_SEASON')
)
UPDATE "League" l SET
  "prizePercent" = ed."prizePercent",
  "promotionSlots" = LEAST(ed.up, ed.n),
  "relegationSlots" = LEAST(ed.down, GREATEST(ed.n - LEAST(ed.up, ed.n), 0))
FROM ed
WHERE l."id" = ed."id";
