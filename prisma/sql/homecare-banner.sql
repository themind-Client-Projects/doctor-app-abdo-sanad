-- Banner placement — owner's answer #47: the رعاية منزلية banner is set by the
-- admin from الإعلانات, with an image link (no upload needed).
--
-- Idempotent. Apply with:
--   psql "$DIRECT_URL" -f prisma/sql/homecare-banner.sql

ALTER TABLE "Banner"
  ADD COLUMN IF NOT EXISTS "placement" TEXT NOT NULL DEFAULT 'HOME';
