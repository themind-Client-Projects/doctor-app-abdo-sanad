-- المفضلات on the patient profile, which read «قريباً». See `model Favorite`.
--
-- Idempotent. Apply with:
--   psql "$DIRECT_URL" -f prisma/sql/favorites.sql

CREATE TABLE IF NOT EXISTS "Favorite" (
  "id"        TEXT PRIMARY KEY,
  "userId"    TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "partnerId" TEXT NOT NULL REFERENCES "Partner"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS "Favorite_userId_partnerId_key" ON "Favorite" ("userId", "partnerId");
CREATE INDEX IF NOT EXISTS "Favorite_userId_createdAt_idx" ON "Favorite" ("userId", "createdAt" DESC);
