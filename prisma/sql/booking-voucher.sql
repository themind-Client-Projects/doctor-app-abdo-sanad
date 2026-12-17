-- Booking: the doctor's own price, the accepted fee, the voucher serial —
-- owner's answers #42–#44. See `model DoctorProfile` and `model Appointment`.
--
-- Idempotent, so it is safe to run against a database that already has it.
-- Apply with:
--   psql "$DIRECT_URL" -f prisma/sql/booking-voucher.sql
--
-- A fresh database created from schema.prisma already has all of this; this
-- file exists for an EXISTING one, where `prisma db push` is not being run.

ALTER TABLE "DoctorProfile"
  ADD COLUMN IF NOT EXISTS "inPersonPrice" DECIMAL(18,3),
  ADD COLUMN IF NOT EXISTS "onlinePrice"   DECIMAL(18,3);

ALTER TABLE "Appointment"
  ADD COLUMN IF NOT EXISTS "feeAcceptedAt" TIMESTAMP(3);

-- SERIAL numbers every existing appointment in one pass, then keeps counting.
ALTER TABLE "Appointment"
  ADD COLUMN IF NOT EXISTS "seq" SERIAL;

-- What a patient told the call centre on a request with no provider named
-- (#45, #47, #51). See `model Order.intake`.
ALTER TABLE "Order"
  ADD COLUMN IF NOT EXISTS "intake" JSONB;
