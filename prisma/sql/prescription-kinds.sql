-- One form, five documents — the doctor's «وصفة جديدة» (owner's answers #17–#25).
-- See `model Prescription` for what each column means.
--
-- Idempotent, so it is safe to run against a database that already has it.
-- Apply with:
--   psql "$DIRECT_URL" -f prisma/sql/prescription-kinds.sql
--
-- A fresh database created from schema.prisma already has all of this; this
-- file exists for an EXISTING one, where `prisma db push` is not being run.

ALTER TABLE "Prescription"
  ADD COLUMN IF NOT EXISTS "kind"               TEXT NOT NULL DEFAULT 'PHARMACY',
  ADD COLUMN IF NOT EXISTS "details"            JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS "recipientId"        TEXT,
  ADD COLUMN IF NOT EXISTS "routeVia"           TEXT,
  ADD COLUMN IF NOT EXISTS "plannedRecipientId" TEXT,
  ADD COLUMN IF NOT EXISTS "sentAt"             TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "cancelledAt"        TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "routedAt"           TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "routedById"         TEXT;

-- A lab's or radiology centre's queue reads by recipient; the call centre's
-- reads the unrouted general ones.
CREATE INDEX IF NOT EXISTS "Prescription_recipientId_status_idx"
  ON "Prescription" ("recipientId", "status");
CREATE INDEX IF NOT EXISTS "Prescription_routeVia_routedAt_idx"
  ON "Prescription" ("routeVia", "routedAt");
