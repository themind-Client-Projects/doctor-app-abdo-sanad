import { completedOrdersOf } from "@/server/services/platform-figures";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { listedPrice, ownPriceOf } from "@/server/services/pricing";
import { publicPhone } from "@/lib/phone";
import { baghdadDayKey, startOfBaghdadDay, startOfBaghdadDayOffset } from "@/lib/time";
import { SLOT_MINUTES, freeSlots, minutesOf, weekdayOfKey } from "@/lib/doctor-slots";
import { withPublic } from "@/lib/api-auth";
import { keysetArgs, okList, toPage } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import { isServiceLive } from "@/lib/labels";
import { bookableDoctor } from "@/server/services/channel-pool";
import { searchDoctorIds } from "@/server/services/search-ids";

/**
 * GET /api/public/doctors — the directory a visitor browses before signing in.
 *
 * Distinct from `/api/v1/doctors`, which is the authenticated mobile surface
 * and is keyset-paginated. This one exists because the browse pages are public
 * and were therefore reading `src/lib/constants/demo-data.ts` — fourteen
 * invented doctors that no admin could edit and no booking could resolve.
 *
 * The shape matches `Doctor` in `src/types/patient` on purpose, so the existing
 * cards, filters and booking drawer render against real rows without a single
 * markup change.
 */

const listQuerySchema = z.object({
  /** Which storefront the visitor is browsing: /doctors vs /sanad/doctors. */
  channel: z.enum(["DIRECT", "SANAD", "COMPLEX"]).default("DIRECT"),
  /**
   * Which consultation this screen sells. It decides the quoted PRICE, the
   * «متاح» flag and the pool — all three were hardwired to IN_PERSON_CONSULT,
   * so مكالمة أطباء advertised «سعر المكالمة 25,000» when `ONLINE_CONSULT` is
   * 15,000, and marked a doctor available for a call on the strength of their
   * clinic-visit flag.
   */
  service: z.enum(["IN_PERSON_CONSULT", "ONLINE_CONSULT"]).default("IN_PERSON_CONSULT"),
  specialty: z.string().trim().min(1).optional(), // slug
  q: z.string().trim().min(1).max(80).optional(),
  governorate: z.string().trim().min(1).optional(), // name, as the city picker uses
  limit: z.coerce.number().int().min(1).max(100).default(12),
  /** Opaque keyset cursor over (createdAt, id) — see api-response.ts. */
  cursor: z.string().optional(),
  /**
   * Doctors belonging to one medical complex. `DoctorProfile.complexId` has
   * always held this; without the filter the complex page's «أطباء المجمع»
   * strip listed the first six doctors on the whole platform.
   */
  complexId: z.string().trim().min(1).optional(),
  /**
   * #45 — «بعرض الأطباء المتاحين في الاختصاص والوقت المطلوب». An instant; only
   * doctors with a free slot containing it are returned.
   */
  at: z.coerce.date().optional(),
});

/**
 * #45 — the doctors with a free slot containing `at`.
 *
 * Decided by `freeSlots`, the same half-hours the booking drawer offers, so a
 * doctor listed as free at a time can actually be booked at it: «10:17» asks
 * for the 10:00 slot, a booking at 10:15 holds it, and a slot already begun —
 * or a day already gone — is nobody's.
 */
async function doctorsFreeAt(at: Date): Promise<string[]> {
  const day = startOfBaghdadDay(at);
  const dayKey = baghdadDayKey(at);
  const asked = Math.floor((at.getTime() - day.getTime()) / 60_000);

  const hours = await prisma.doctorSchedule.findMany({
    where: { isActive: true, dayOfWeek: weekdayOfKey(dayKey) },
    select: { doctorId: true, dayOfWeek: true, startTime: true, endTime: true },
  });
  if (hours.length === 0) return [];
  const taken = await prisma.appointment.findMany({
    where: {
      doctorId: { in: hours.map((h) => h.doctorId) },
      status: "scheduled",
      deletedAt: null,
      date: { gte: day, lt: startOfBaghdadDayOffset(-1, at) },
    },
    select: { doctorId: true, time: true },
  });

  return hours
    .filter((h) => {
      const booked = taken
        .filter((t) => t.doctorId === h.doctorId)
        // Free text: «9:00» typed at the desk is the 09:00 slot.
        .map((t) => ({ day: dayKey, time: t.time.trim().replace(/^(\d):/, "0$1:") }));
      return freeSlots([h], booked, dayKey).some((slot) => {
        const start = minutesOf(slot);
        return start !== null && start <= asked && asked < start + SLOT_MINUTES;
      });
    })
    .map((h) => h.doctorId);
}

/** `DoctorProfile.gender` is a free String; the UI type is a strict union. */
function toGender(value: string | null): "male" | "female" {
  return value === "FEMALE" || value === "أنثى" ? "female" : "male";
}

export const GET = withPublic(async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { channel, service, specialty, q, governorate, complexId, limit, cursor, at } = parseQuery(
    req.nextUrl.searchParams,
    listQuerySchema
  );

  // Folded for أ/ا, ة/ه, ى/ي and matched word by word — see `search-ids`.
  const matching = await searchDoctorIds(q);
  const free = at ? await doctorsFreeAt(at) : null;

  const where: Prisma.DoctorProfileWhereInput = {
    // Only a doctor who can actually be booked: a live partner, sold in this
    // storefront (/doctors and /sanad/doctors are the same page against
    // different pools), offering THIS consultation. Anyone else produces a
    // booking that dispatch rejects or the provider cannot serve.
    ...bookableDoctor(channel, service),
    ...(matching ? { id: { in: matching } } : {}),
    ...(specialty ? { specialty: { slug: specialty } } : {}),
    // Two OR groups at one level would overwrite each other, so both live
    // inside AND. An empty AND is a no-op.
    AND: [
      ...(free ? [{ id: { in: free } }] : []),
      // EITHER column. `DoctorProfile.complexId` is the one the requirement
      // names, but `Partner.complexId` is the one the onboarding screens
      // actually write — matching only the first returns nothing for every
      // complex in this database. They mean the same thing, so accept both
      // rather than silently listing no doctors.
      ...(complexId
        ? [{ OR: [{ complexId }, { user: { partner: { complexId } } }] }]
        : []),
      // The admin's governorate lives on `Partner`; the account's is only the
      // fallback for a partner that has none — the same order the card reads.
      ...(governorate
        ? [
            {
              OR: [
                { user: { partner: { governorate: { name: governorate } } } },
                { user: { governorate: { name: governorate }, partner: { governorateId: null } } },
              ],
            },
          ]
        : []),
    ],
  };

  // Keyset, not offset: the list is ordered by createdAt desc, so a doctor
  // onboarded between page 1 and page 2 shifts everything down — the reader
  // sees a duplicate and silently misses someone.
  const keyset = keysetArgs(cursor, limit);
  const rows = await prisma.doctorProfile.findMany({
    where: keyset.where ? { AND: [where, keyset.where] } : where,
    take: keyset.take,
    orderBy: keyset.orderBy,
    select: {
      // #44 — the doctor's own consultation prices, when they set them.
      inPersonPrice: true,
      onlinePrice: true,
      createdAt: true,
      id: true,
      experience: true,
      gender: true,
      specialty: { select: { slug: true, name: true } },
      user: {
        select: {
          name: true,
          image: true,
          phone: true,
          governorate: { select: { name: true } },
          partner: {
            select: {
              // The booking endpoint matches `providerId` against `Partner`,
              // while this list is keyed by `DoctorProfile.id`. Without the
              // partner id the client has no way to name the provider it just
              // showed — the same id-space confusion that has produced three
              // shipped defects in this codebase.
              id: true,
              // «إدارة الشركاء» edits these on `Partner`. Reading them from the
              // account meant a doctor renamed or moved to another governorate
              // stayed as they were in the patient app.
              name: true,
              phone: true,
              governorate: { select: { name: true } },
              rating: true,
              address: true,
              status: true,
              // The consultation price the patient is quoted comes from the
              // partner's own service config, not from a hardcoded string.
              serviceConfigs: {
                where: { serviceType: service },
                select: { status: true },
                take: 1,
              },
            },
          },
        },
      },
    },
  });

  // One lookup for the platform base price, rather than a join per doctor.
  const priceRow = await prisma.priceConfig.findUnique({
    where: { serviceType: service },
    select: { basePrice: true, sanadPrice: true, complexPrice: true, discountPercent: true, isActive: true },
  });
  const { items, page } = toPage(rows, limit);

  const done = await completedOrdersOf(items.flatMap((d) => (d.user.partner ? [d.user.partner.id] : [])));
  const data = items.map((d) => {
    // The channel's price, or the doctor's own (#44), less the admin's standing
    // discount — which this list never showed, though the booking applied it.
    const fee = listedPrice(priceRow, channel, ownPriceOf(d, service));
    return {
      id: d.id,
      /** `Partner.id` — what POST /api/v1/me/bookings needs as `providerId`. */
      partnerId: d.user.partner?.id ?? null,
      name: d.user.partner?.name || d.user.name || "",
      specialty: d.specialty?.name ?? "",
      specialtyId: d.specialty?.slug ?? "",
      rating: d.user.partner?.rating ?? 0,
      /** Orders really completed. */
      completedTasks: done.get(d.user.partner?.id ?? "") ?? 0,
      location: d.user.partner?.governorate?.name ?? d.user.governorate?.name ?? "",
      clinic: d.user.partner?.address ?? "",
      phone: publicPhone(d.user.partner?.phone || d.user.phone),
      price: fee?.toString() ?? "",
      /** The same fee as money is sent everywhere else: a number, or null. */
      fee: fee?.toNumber() ?? null,
      // "Available" means the REQUESTED consultation service is switched on —
      // the same flag the admin toggles on إدارة الخدمات. REACTIVATED counts:
      // "إعادة التفعيل" never writes ACTIVE back, so testing for ACTIVE alone
      // marked every reactivated doctor «غير متاح» for good — while this route's
      // own [id] sibling said the opposite about the same doctor.
      isAvailable: isServiceLive(d.user.partner?.serviceConfigs?.[0]?.status),
      experience: d.experience === null ? "" : String(d.experience),
      gender: toGender(d.gender),
      image: d.user.image ?? undefined,
    };
  });

  return okList(data, page, { requestId });
});

export { listQuerySchema as publicDoctorsQuerySchema };
