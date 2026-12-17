-- Complex card images (the user's request on #48) and the public blood-donor
-- list (owner's answer #53). See `model MedicalComplex` and
-- `model BloodBankRequest`.
--
-- Idempotent. Apply with:
--   psql "$DIRECT_URL" -f prisma/sql/complex-image-blood-donors.sql

ALTER TABLE "MedicalComplex"
  ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;

ALTER TABLE "BloodBankRequest"
  ADD COLUMN IF NOT EXISTS "area"         TEXT,
  ADD COLUMN IF NOT EXISTS "approvedAt"   TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "approvedById" TEXT,
  ADD COLUMN IF NOT EXISTS "available"    BOOLEAN NOT NULL DEFAULT true;

-- The public list reads approved, available donors by blood type.
CREATE INDEX IF NOT EXISTS "BloodBankRequest_donor_list_idx"
  ON "BloodBankRequest" ("requestType", "bloodType", "available")
  WHERE "approvedAt" IS NOT NULL;
