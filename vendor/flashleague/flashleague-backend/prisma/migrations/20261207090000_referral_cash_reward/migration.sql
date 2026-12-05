-- Invite a friend now also pays cash. Pending invites get the new reward;
-- already-completed ones were paid tokens only, so they record 0 cash.
ALTER TABLE "Referral" ADD COLUMN "rewardCash" INTEGER NOT NULL DEFAULT 25000;
UPDATE "Referral" SET "rewardCash" = 0 WHERE "status" = 'COMPLETED';
