-- Uploaded files (owner's answers #19, #29, #30, #41, #54). See
-- `model StoredFile`. Idempotent. Apply with:
--   psql "$DIRECT_URL" -f prisma/sql/stored-files.sql

CREATE TABLE IF NOT EXISTS "StoredFile" (
  "id"           TEXT PRIMARY KEY,
  "storageKey"   TEXT NOT NULL,
  "purpose"      TEXT NOT NULL,
  "name"         TEXT NOT NULL,
  "contentType"  TEXT NOT NULL,
  "size"         INTEGER NOT NULL,
  "uploadedById" TEXT NOT NULL,
  "patientId"    TEXT,
  "partnerId"    TEXT,
  "complexId"    TEXT,
  "status"       TEXT NOT NULL DEFAULT 'APPROVED',
  "reviewNote"   TEXT,
  "reviewedById" TEXT,
  "reviewedAt"   TIMESTAMP(3),
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deletedAt"    TIMESTAMP(3)
);

CREATE UNIQUE INDEX IF NOT EXISTS "StoredFile_storageKey_key" ON "StoredFile" ("storageKey");
CREATE INDEX IF NOT EXISTS "StoredFile_patientId_deletedAt_idx" ON "StoredFile" ("patientId", "deletedAt");
CREATE INDEX IF NOT EXISTS "StoredFile_partnerId_purpose_status_idx" ON "StoredFile" ("partnerId", "purpose", "status");
CREATE INDEX IF NOT EXISTS "StoredFile_complexId_purpose_idx" ON "StoredFile" ("complexId", "purpose");
CREATE INDEX IF NOT EXISTS "StoredFile_status_purpose_idx" ON "StoredFile" ("status", "purpose");
