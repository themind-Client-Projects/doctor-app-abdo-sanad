-- The internal referral rate per complex (owner's answer #28). See
-- `MedicalComplex.referralRate`. Idempotent. Apply with:
--   psql "$DIRECT_URL" -f prisma/sql/complex-referral-rate.sql

ALTER TABLE "MedicalComplex"
  ADD COLUMN IF NOT EXISTS "referralRate" DECIMAL(5, 2);

ALTER TABLE "MedicalComplex" DROP CONSTRAINT IF EXISTS "MedicalComplex_referralRate_range";
ALTER TABLE "MedicalComplex"
  ADD CONSTRAINT "MedicalComplex_referralRate_range" CHECK ("referralRate" IS NULL OR ("referralRate" >= 0 AND "referralRate" <= 100));
