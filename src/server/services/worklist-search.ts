import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ARABIC_TRANSLATE_FROM, ARABIC_TRANSLATE_TO, arabicWords } from "@/lib/arabic-search";

/**
 * Search for the call centre's worklists, over every row rather than the
 * hundred on screen. Same folding as `search-ids.ts`; what this adds is the
 * phone: an employee types «0780…» as the caller says it, and the number is
 * stored `964780…`.
 */
export function phoneWords(q: string | null | undefined): string[] {
  return arabicWords(q).map((w) =>
    /^\d+$/.test(w) ? w.replace(/^00964|^964(?=7)|^0+(?=\d)/, "") || w : w
  );
}

function matches(haystack: Prisma.Sql, words: string[]): Prisma.Sql {
  const folded = Prisma.sql`translate(lower(${haystack}), ${ARABIC_TRANSLATE_FROM}::text, ${ARABIC_TRANSLATE_TO}::text)`;
  return Prisma.join(
    words.map((w) => Prisma.sql`strpos(${folded}, ${w}::text) > 0`),
    " AND "
  );
}

const run = async (query: Prisma.Sql) => (await prisma.$queryRaw<{ id: string }[]>(query)).map((r) => r.id);

/** Each returns null for a query with no word: no text filter at all. */
export async function searchPatientIds(q: string | undefined) {
  const words = phoneWords(q);
  if (!words.length) return null;
  return run(Prisma.sql`
    SELECT u.id FROM "User" u
    WHERE u.role = 'PATIENT' AND u."deletedAt" IS NULL AND ${matches(Prisma.sql`concat_ws(' ', u.name, u.phone)`, words)}`);
}

export async function searchLabSampleIds(q: string | undefined) {
  const words = phoneWords(q);
  if (!words.length) return null;
  const hay = Prisma.sql`concat_ws(' ', s."sampleType", o."patientName", o."patientPhone", o."orderNumber", u.name, u.phone, p.name)`;
  return run(Prisma.sql`
    SELECT s.id FROM "LabSample" s
    LEFT JOIN "Order" o ON o.id = s."orderId"
    LEFT JOIN "Prescription" rx ON rx.id = s."prescriptionId"
    LEFT JOIN "User" u ON u.id = rx."patientId"
    LEFT JOIN "Partner" p ON p.id = s."labId"
    WHERE ${matches(hay, words)}`);
}

export async function searchRadiologyIds(q: string | undefined) {
  const words = phoneWords(q);
  if (!words.length) return null;
  const hay = Prisma.sql`concat_ws(' ', r."requestType", r."equipmentType", o."patientName", o."patientPhone", o."orderNumber", u.name, u.phone, p.name)`;
  return run(Prisma.sql`
    SELECT r.id FROM "RadiologyRequest" r
    LEFT JOIN "Order" o ON o.id = r."orderId"
    LEFT JOIN "Prescription" rx ON rx.id = r."prescriptionId"
    LEFT JOIN "User" u ON u.id = rx."patientId"
    LEFT JOIN "Partner" p ON p.id = r."centerId"
    WHERE ${matches(hay, words)}`);
}

export async function searchPrescriptionIds(q: string | undefined) {
  const words = phoneWords(q);
  if (!words.length) return null;
  const hay = Prisma.sql`concat_ws(' ', rx.id, rx.notes, o."patientName", o."patientPhone", o."orderNumber", u.name, u.phone, d.name, p.name)`;
  return run(Prisma.sql`
    SELECT rx.id FROM "Prescription" rx
    LEFT JOIN "Order" o ON o.id = rx."orderId"
    LEFT JOIN "User" u ON u.id = rx."patientId"
    LEFT JOIN "DoctorProfile" dp ON dp.id = rx."doctorId"
    LEFT JOIN "User" d ON d.id = dp."userId"
    LEFT JOIN "Partner" p ON p.id = coalesce(rx."pharmacyId", rx."recipientId")
    WHERE ${matches(hay, words)}`);
}

export async function searchOnlineCallIds(q: string | undefined) {
  const words = phoneWords(q);
  if (!words.length) return null;
  const hay = Prisma.sql`concat_ws(' ', u.name, u.phone, d.name, s.name, o."orderNumber")`;
  return run(Prisma.sql`
    SELECT a.id FROM "Appointment" a
    LEFT JOIN "User" u ON u.id = a."patientId"
    LEFT JOIN "DoctorProfile" dp ON dp.id = a."doctorId"
    LEFT JOIN "User" d ON d.id = dp."userId"
    LEFT JOIN "Specialty" s ON s.id = dp."specialtyId"
    LEFT JOIN "Order" o ON o.id = a."orderId"
    WHERE a.type = 'ONLINE' AND ${matches(hay, words)}`);
}

/** «D-6UY02» is how a donor is named to everyone but the staff (#53). */
export async function searchBloodIds(q: string | undefined) {
  const words = phoneWords(q);
  if (!words.length) return null;
  const hay = Prisma.sql`concat_ws(' ', b."fullName", b.phone, b."donorName", b."operationType", b."operationPlace", b.area, g.name,
    'D-' || right(b.id, 5), 'D-' || right(b."donorId", 5))`;
  return run(Prisma.sql`
    SELECT b.id FROM "BloodBankRequest" b
    LEFT JOIN "Governorate" g ON g.id = b."governorateId"
    WHERE ${matches(hay, words)}`);
}
