-- Readable order numbers. `Order.orderNumber` defaulted to a cuid, and no code
-- path ever assigned one, so every order made in the app — a booking, a
-- patient request, a call-centre order — was shown to the patient and to staff
-- as «cmxrngute00029lu7tgp82kuu». Only seeded orders read «WR-0022».
--
-- The database now numbers them: WR-0103, WR-0104, … continuing after the
-- highest WR number present. Idempotent. Apply with:
--   psql "$DIRECT_URL" -f prisma/sql/order-number-sequence.sql

CREATE SEQUENCE IF NOT EXISTS "Order_number_seq";

-- Start after the highest existing WR number (only ever moves forward).
SELECT setval(
  '"Order_number_seq"',
  GREATEST(
    (SELECT COALESCE(MAX(substring("orderNumber" FROM 4)::int), 0)
       FROM "Order" WHERE "orderNumber" ~ '^WR-[0-9]+$'),
    (SELECT last_value FROM "Order_number_seq")
  )
);

ALTER TABLE "Order"
  ALTER COLUMN "orderNumber"
  SET DEFAULT ('WR-' || lpad(nextval('"Order_number_seq"')::text, 4, '0'));

-- Orders already carrying a raw id get a real number, oldest first.
UPDATE "Order" o
   SET "orderNumber" = 'WR-' || lpad(nextval('"Order_number_seq"')::text, 4, '0')
  FROM (SELECT id FROM "Order" WHERE "orderNumber" ~ '^c[a-z0-9]{20,}$' ORDER BY "createdAt") r
 WHERE o.id = r.id;
