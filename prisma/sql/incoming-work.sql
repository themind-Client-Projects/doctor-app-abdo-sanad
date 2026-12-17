-- جدول العمل الوارد — one section's استلمت / جهزت / أرسلت on one piece of work
-- (the owner's answers #9–#16). See `model IncomingWork` for why the presses
-- live in their own table rather than on each of the three sources.
--
-- Idempotent, so it is safe to run against a database that already has it.
-- Apply with:
--   psql "$DIRECT_URL" -f prisma/sql/incoming-work.sql
--
-- A fresh database created from schema.prisma already has all of this; this
-- file exists for an EXISTING one, where `prisma db push` is not being run.

CREATE TABLE IF NOT EXISTS "IncomingWork" (
  "id"           TEXT         NOT NULL,
  "partnerId"    TEXT         NOT NULL,
  "sourceType"   TEXT         NOT NULL,
  "sourceId"     TEXT         NOT NULL,
  "receivedAt"   TIMESTAMP(3),
  "receivedById" TEXT,
  "preparedAt"   TIMESTAMP(3),
  "preparedById" TEXT,
  "sentAt"       TIMESTAMP(3),
  "sentById"     TEXT,
  "rejectedAt"   TIMESTAMP(3),
  "rejectedById" TEXT,
  "rejectReason" TEXT,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"    TIMESTAMP(3) NOT NULL,
  CONSTRAINT "IncomingWork_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'IncomingWork_partnerId_fkey'
      AND conrelid = '"IncomingWork"'::regclass
  ) THEN
    ALTER TABLE "IncomingWork"
      ADD CONSTRAINT "IncomingWork_partnerId_fkey"
      FOREIGN KEY ("partnerId") REFERENCES "Partner"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- The table is read per section: "my open row for this order" on every press,
-- and "my most recently touched work" for the archive tab.
CREATE INDEX IF NOT EXISTS "IncomingWork_partnerId_sourceType_sourceId_idx"
  ON "IncomingWork" ("partnerId", "sourceType", "sourceId");
CREATE INDEX IF NOT EXISTS "IncomingWork_partnerId_updatedAt_idx"
  ON "IncomingWork" ("partnerId", "updatedAt" DESC);
