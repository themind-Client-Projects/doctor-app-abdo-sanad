#!/usr/bin/env bash
# A throwaway Postgres for the tests, on this machine only: npm run test:db
#
# The tests write — they place orders, settle them, move wallets. Pointed at the
# shared database, one of them left 495,000 in a real provider's wallet over a
# few weeks. vitest.config.ts uses this copy unless told otherwise.
set -euo pipefail
cd "$(dirname "$0")/.."
DIR="$PWD/.test-db"; PORT=5466; URL="postgresql://warid@127.0.0.1:$PORT/warid"
export DATABASE_URL="$URL" DIRECT_URL="$URL" SUPABASE_SERVICE_ROLE_KEY="" ULTRAMSG_TOKEN="" RESEND_API_KEY=""

command -v initdb >/dev/null || { echo "Postgres is not installed: brew install postgresql"; exit 1; }
if [ "${1:-}" = "stop" ]; then pg_ctl -D "$DIR/data" stop -m fast; exit 0; fi

if ! pg_isready -q -h 127.0.0.1 -p $PORT; then
  [ -d "$DIR/data" ] || { mkdir -p "$DIR"; initdb -D "$DIR/data" -U warid -A trust --locale=C -E UTF8 >/dev/null; }
  pg_ctl -D "$DIR/data" -l "$DIR/pg.log" -w start \
    -o "-p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories='$DIR'" >/dev/null
fi
if psql "$URL" -Atqc 'select 1 from "User" limit 1' >/dev/null 2>&1; then echo "ready: $URL"; exit 0; fi

createdb -h 127.0.0.1 -p $PORT -U warid warid 2>/dev/null || true
psql "$URL" -qc 'CREATE SEQUENCE IF NOT EXISTS "Order_number_seq"'
npx prisma db push >/dev/null
for f in seed seed-doctors seed-network seed-flags seed-storefront seed-operations seed-patient-wallets seed-patient-notifications seed-demo-fill; do
  npx tsx "prisma/$f.ts" >/dev/null
done
for f in prisma/sql/*.sql; do psql "$URL" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null 2>&1; done
# What the seeds leave inconsistent and the tests rely on.
psql "$URL" -q <<'SQL'
UPDATE "Partner" SET "complexId" = NULL WHERE "id" IN (SELECT "partnerId" FROM "MedicalComplex");
UPDATE "DoctorProfile" d SET "complexId" = p."complexId" FROM "Partner" p WHERE p."userId" = d."userId";
SQL
npx tsx scripts/recompute-partner-ratings.ts >/dev/null
echo "created: $URL"
