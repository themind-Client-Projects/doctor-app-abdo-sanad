-- The patient-app audit of 2026-12-21. See the models of the same names.
--
-- Additive and idempotent, so it is safe to run against a database that
-- already has it. Apply with:
--   psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f prisma/sql/patient-app-audit.sql

-- An online consultation paid from the wallet is an Order; its slot was a line
-- in `notes`, so it held no time and two patients could take the same one.
ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS "orderId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Appointment_orderId_key" ON "Appointment" ("orderId");
DO $$ BEGIN
  ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_orderId_fkey"
    FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Which storefront it was booked from: rescheduling reads the doctor there.
ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS "source" "OrderSource";

-- The membership use a booking spent, given back when it is cancelled.
ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS "entitlementId" TEXT;
ALTER TABLE "Order"       ADD COLUMN IF NOT EXISTS "entitlementId" TEXT;

-- Values the owner sets that are neither a price nor a switch.
CREATE TABLE IF NOT EXISTS "AppSetting" (
  "key"       TEXT PRIMARY KEY,
  "value"     TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
