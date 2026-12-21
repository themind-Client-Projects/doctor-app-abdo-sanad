import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ARABIC_TRANSLATE_FROM, ARABIC_TRANSLATE_TO, arabicWords } from "@/lib/arabic-search";
import { PARTNER_TYPE_LABELS, SERVICE_TYPE_LABELS } from "@/lib/labels";

/**
 * The server half of `matchesArabic`: the ids whose fields hold EVERY word of
 * the query, both sides folded with the same table.
 *
 * Prisma's `contains` cannot fold a column, so the match runs in SQL and hands
 * back ids for the caller's own `where` — visibility (active, channel, not
 * deleted) stays there and is not repeated here.
 *
 * Every user-typed word is a bound parameter. `strpos`, not LIKE, so nothing in
 * it can act as a wildcard.
 */

/** `strpos(<folded haystack>, word) > 0` for each word, all required. */
function hasEveryWord(haystack: Prisma.Sql, words: string[]): Prisma.Sql {
  const folded = Prisma.sql`translate(lower(${haystack}), ${ARABIC_TRANSLATE_FROM}::text, ${ARABIC_TRANSLATE_TO}::text)`;
  return Prisma.join(
    words.map((w) => Prisma.sql`strpos(${folded}, ${w}::text) > 0`),
    " AND "
  );
}

/** `CASE <column> WHEN 'LAB' THEN 'مختبر' … END`, from the shared labels. */
function labelCase(column: Prisma.Sql, labels: Record<string, string>): Prisma.Sql {
  const whens = Object.entries(labels).map(([k, v]) => Prisma.sql`WHEN ${k}::text THEN ${v}::text`);
  return Prisma.sql`CASE ${column}::text ${Prisma.join(whens, " ")} END`;
}

/**
 * `DoctorProfile` ids matching `q`, or null when `q` holds no word — the caller
 * then applies no text filter at all.
 *
 * Searches what the card prints: name, specialty, governorate, clinic address.
 * «طبيب» and «دكتور» are words of every doctor, so «طبيب أطفال» finds the
 * paediatrician instead of nobody.
 */
export async function searchDoctorIds(q: string | undefined): Promise<string[] | null> {
  const words = arabicWords(q);
  if (words.length === 0) return null;
  const haystack = Prisma.sql`concat_ws(' ',
    coalesce(nullif(p.name, ''), u.name), s.name, coalesce(pg.name, ug.name), p.address, ${"طبيب دكتور"}::text)`;
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT d.id
    FROM "DoctorProfile" d
    JOIN "User" u ON u.id = d."userId"
    LEFT JOIN "Partner" p ON p."userId" = u.id
    LEFT JOIN "Specialty" s ON s.id = d."specialtyId"
    LEFT JOIN "Governorate" pg ON pg.id = p."governorateId"
    LEFT JOIN "Governorate" ug ON ug.id = u."governorateId"
    WHERE ${hasEveryWord(haystack, words)}`;
  return rows.map((r) => r.id);
}

/**
 * `Partner` ids matching `q`, or null when `q` holds no word.
 *
 * Name, address, governorate, the complex it owns or belongs to, what kind of
 * provider it is and the services it has switched on — so «تمريض» finds a
 * nursing centre whose name does not say so.
 */
export async function searchPartnerIds(q: string | undefined): Promise<string[] | null> {
  const words = arabicWords(q);
  if (words.length === 0) return null;
  const haystack = Prisma.sql`concat_ws(' ',
    p.name, p.address, g.name, oc.name, mc.name,
    ${labelCase(Prisma.sql`p.type`, PARTNER_TYPE_LABELS)},
    (SELECT string_agg(${labelCase(Prisma.sql`c."serviceType"`, SERVICE_TYPE_LABELS)}, ' ')
       FROM "ServiceConfig" c
      WHERE c."partnerId" = p.id AND c.status::text IN ('ACTIVE', 'REACTIVATED')))`;
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT p.id
    FROM "Partner" p
    LEFT JOIN "Governorate" g ON g.id = p."governorateId"
    LEFT JOIN "MedicalComplex" oc ON oc."partnerId" = p.id AND oc."deletedAt" IS NULL
    LEFT JOIN "MedicalComplex" mc ON mc.id = p."complexId" AND mc."deletedAt" IS NULL
    WHERE ${hasEveryWord(haystack, words)}`;
  return rows.map((r) => r.id);
}
