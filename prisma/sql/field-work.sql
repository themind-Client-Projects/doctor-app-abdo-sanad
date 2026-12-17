-- Nurse and driver field work — owner's answers #33, #38, #39, #40.
-- See `model Order` (trip destination, cash collected) and `model Debt` (orderId).
--
-- Idempotent, so it is safe to run against a database that already has it.
-- Apply with:
--   psql "$DIRECT_URL" -f prisma/sql/field-work.sql
--
-- A fresh database created from schema.prisma already has all of this; this
-- file exists for an EXISTING one, where `prisma db push` is not being run.

ALTER TABLE "Order"
  ADD COLUMN IF NOT EXISTS "destinationGovernorateId" TEXT,
  ADD COLUMN IF NOT EXISTS "destinationArea"          TEXT,
  ADD COLUMN IF NOT EXISTS "destinationLandmark"      TEXT,
  ADD COLUMN IF NOT EXISTS "tripType"                 TEXT,
  ADD COLUMN IF NOT EXISTS "companionServices"        TEXT,
  ADD COLUMN IF NOT EXISTS "cashCollectedById"        TEXT,
  ADD COLUMN IF NOT EXISTS "cashCollectedAt"          TIMESTAMP(3);

ALTER TABLE "Debt"
  ADD COLUMN IF NOT EXISTS "orderId" TEXT;

-- The provider's wallet sums its open cash debts on every load.
CREATE INDEX IF NOT EXISTS "Debt_orderId_idx" ON "Debt" ("orderId");
