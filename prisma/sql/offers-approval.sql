-- Offers submitted by providers, shown only once the admin approves them
-- (owner's answer #52). See `model Campaign`.
--
-- Idempotent. Every existing campaign was created by an admin, so it is
-- APPROVED by the column default. Apply with:
--   psql "$DIRECT_URL" -f prisma/sql/offers-approval.sql

ALTER TABLE "Campaign"
  ADD COLUMN IF NOT EXISTS "status"     TEXT NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN IF NOT EXISTS "reviewNote" TEXT;

CREATE INDEX IF NOT EXISTS "Campaign_status_idx" ON "Campaign" ("status");
