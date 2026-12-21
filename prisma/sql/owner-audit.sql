-- The owner-dashboard audit of 2026-12-21. See the models of the same names.
--
-- Additive and idempotent. Apply BEFORE deploying the code that reads it:
--   psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f prisma/sql/owner-audit.sql

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "sessionsValidFrom" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "lastSeenAt"        TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "ErrorEvent" (
  "id"        TEXT PRIMARY KEY,
  "requestId" TEXT,
  "method"    TEXT NOT NULL,
  "path"      TEXT NOT NULL,
  "message"   TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "ErrorEvent_createdAt_idx" ON "ErrorEvent" ("createdAt" DESC);

-- What moved a partner's balance. Filled for old rows from the wording the code
-- itself wrote; anything else is left null.
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "kind" TEXT;
UPDATE "Transaction" SET "kind" = CASE
    WHEN "description" LIKE 'عكس تسوية%' THEN 'REVERSAL'
    WHEN "description" LIKE 'تسوية الطلب%' THEN 'SETTLEMENT'
    WHEN "description" LIKE 'تسديد دين%' THEN 'DEBT'
  END
WHERE "kind" IS NULL
  AND ("description" LIKE 'عكس تسوية%' OR "description" LIKE 'تسوية الطلب%' OR "description" LIKE 'تسديد دين%');

-- Invoices had no number to quote and nowhere to say what they are for.
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "seq" SERIAL;
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "reason" TEXT;
