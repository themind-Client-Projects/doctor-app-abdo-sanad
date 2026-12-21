-- The employee-dashboard audit of 2026-12-21. See the models of the same names.
--
-- Additive and idempotent. Apply BEFORE deploying the code that reads it:
--   psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f prisma/sql/employee-audit.sql

ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS "callStage"     TEXT;
ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS "callStartedAt" TIMESTAMP(3);
ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS "callEndedAt"   TIMESTAMP(3);

ALTER TABLE "LabSample"        ADD COLUMN IF NOT EXISTS "prescriptionId" TEXT;
ALTER TABLE "RadiologyRequest" ADD COLUMN IF NOT EXISTS "prescriptionId" TEXT;
DO $$ BEGIN
  ALTER TABLE "LabSample" ADD CONSTRAINT "LabSample_prescriptionId_fkey"
    FOREIGN KEY ("prescriptionId") REFERENCES "Prescription"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "RadiologyRequest" ADD CONSTRAINT "RadiologyRequest_prescriptionId_fkey"
    FOREIGN KEY ("prescriptionId") REFERENCES "Prescription"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "Prescription" ADD COLUMN IF NOT EXISTS "wantsDelivery" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "LabSample_prescriptionId_idx"        ON "LabSample" ("prescriptionId");
CREATE INDEX IF NOT EXISTS "RadiologyRequest_prescriptionId_idx" ON "RadiologyRequest" ("prescriptionId");
