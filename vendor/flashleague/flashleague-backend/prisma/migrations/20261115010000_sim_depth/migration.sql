-- AlterTable
ALTER TABLE "Match" ADD COLUMN "homeTacticsJson" TEXT, ADD COLUMN "awayTacticsJson" TEXT;

-- AlterTable
ALTER TABLE "MatchEvent" ADD COLUMN "detail" TEXT;

-- AlterTable
ALTER TABLE "Prediction" ADD COLUMN "odds" DOUBLE PRECISION;
