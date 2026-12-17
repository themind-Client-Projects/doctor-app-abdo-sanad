-- The specialty list, fixed at the owner's twelve — answer #50: «تُعتمد القائمة
-- التالية بدون تكرار: طب عام · باطنية وقلبية · أطفال · نسائية وتوليد · جراحة
-- عامة · عظام ومفاصل · عيون · أنف وأذن وحنجرة · جلدية وتجميل · أسنان · بولية ·
-- نفسية وعصبية».
--
-- Keyed by slug, which is what every client branches on, so renaming keeps
-- every doctor's link. The three specialties not on the owner's list are
-- DEACTIVATED, not deleted: their doctors keep the link and can still be found
-- by name, and the admin may reassign them (the user's call, 2026-12-17).
--
-- Idempotent. Apply with:
--   psql "$DIRECT_URL" -f prisma/sql/specialties-owner-list.sql

INSERT INTO "Specialty" ("id", "slug", "name", "sortOrder", "isActive", "createdAt", "updatedAt")
VALUES
  ('spec_general_medicine', 'general-medicine', 'طب عام', 0, true, now(), now()),
  ('spec_general_surgery',  'general-surgery',  'جراحة عامة', 4, true, now(), now())
ON CONFLICT ("slug") DO NOTHING;

UPDATE "Specialty" AS s SET "name" = v.name, "sortOrder" = v.ord, "isActive" = true, "updatedAt" = now()
FROM (VALUES
  ('general-medicine',  'طب عام',            0),
  ('internal-medicine', 'باطنية وقلبية',     1),
  ('pediatrics',        'أطفال',             2),
  ('gynecology',        'نسائية وتوليد',     3),
  ('general-surgery',   'جراحة عامة',        4),
  ('orthopedics',       'عظام ومفاصل',       5),
  ('ophthalmology',     'عيون',              6),
  ('ent',               'أنف وأذن وحنجرة',   7),
  ('dermatology',       'جلدية وتجميل',      8),
  ('dentistry',         'أسنان',             9),
  ('urology',           'بولية',            10),
  ('mental-health',     'نفسية وعصبية',     11)
) AS v(slug, name, ord)
WHERE s."slug" = v.slug;

UPDATE "Specialty" SET "isActive" = false, "sortOrder" = 100, "updatedAt" = now()
WHERE "slug" IN ('oncology', 'nutrition', 'palliative-care');
