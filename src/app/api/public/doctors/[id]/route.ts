import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { providerMedia } from "@/server/services/stored-files";
import { baghdadDayKey, startOfBaghdadDay } from "@/lib/time";
import { ownPriceOf } from "@/server/services/pricing";
import { withPublic } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import { SERVICE_TYPE_LABELS } from "@/lib/labels";
import { readPartnerRating } from "@/server/services/partner-rating";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/public/doctors/[id] — one doctor, for the profile screen.
 *
 * The detail pages were looking the id up in `demo-data.ts`, so every link from
 * the now-real listing resolved to nothing and rendered "لم يتم العثور على
 * الطبيب" — the list was wired and the page it linked to was not.
 *
 * `id` is a `DoctorProfile.id`, matching what the list returns. Public, like
 * the list: a visitor can read a profile before signing in, and only booking
 * is gated.
 */

const querySchema = z.object({
  channel: z.enum(["DIRECT", "SANAD", "COMPLEX"]).default("DIRECT"),
  /** Which consultation is being quoted — see the list sibling. */
  service: z.enum(["IN_PERSON_CONSULT", "ONLINE_CONSULT"]).default("IN_PERSON_CONSULT"),
});

function toGender(value: string | null): "male" | "female" {
  return value === "FEMALE" || value === "أنثى" ? "female" : "male";
}

export const GET = withPublic<Ctx>(async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const { channel, service } = parseQuery(req.nextUrl.searchParams, querySchema);

  const d = await prisma.doctorProfile.findFirst({
    where: {
      id,
      // Same visibility rule as the list. A doctor who is not bookable must not
      // have a reachable profile with a booking button on it.
      user: {
        isActive: true,
        deletedAt: null,
        partner: {
          status: "ACTIVE",
          deletedAt: null,
          channels: { some: { channel, status: { not: "SUSPENDED" } } },
        },
      },
    },
    select: {
      id: true,
      experience: true,
      // #44 — the doctor's own consultation prices.
      inPersonPrice: true,
      onlinePrice: true,
      gender: true,
      specialty: { select: { slug: true, name: true } },
      schedules: {
        where: { isActive: true },
        orderBy: { dayOfWeek: "asc" },
        select: { dayOfWeek: true, startTime: true, endTime: true },
      },
      user: {
        select: {
          name: true,
          image: true,
          phone: true,
          governorate: { select: { name: true } },
          partner: {
            select: {
              // `Partner.id` — the booking endpoint's `providerId`. See the
              // list sibling: this payload is keyed by `DoctorProfile.id`.
              id: true,
              rating: true,
              totalTasks: true,
              address: true,
              serviceConfigs: {
                where: { status: { in: ["ACTIVE", "REACTIVATED"] } },
                select: { serviceType: true },
              },
            },
          },
        },
      },
    },
  });

  if (!d) return fail(ErrorCode.NOT_FOUND, 404, "الطبيب غير موجود", { requestId });

  // The doctor's rating is their PARTNER's — one row, so the count is
  // affordable here in a way it is not on the list.
  const rating = d.user.partner?.id
    ? await readPartnerRating(d.user.partner.id)
    : { average: 0, count: 0 };

  const price = await prisma.priceConfig.findUnique({
    where: { serviceType: service },
    select: { basePrice: true, sanadPrice: true, complexPrice: true },
  });
  // The channel decides the quote, exactly as the list and `quoteService` do —
  // a profile must not advertise a price the list disagreed with.
  const quoted = !price
    ? null
    : channel === "SANAD"
      ? Number(price.sanadPrice ?? price.basePrice)
      : channel === "COMPLEX"
        ? Number(price.complexPrice ?? price.basePrice)
        : Number(price.basePrice);

  // #44 — the doctor's own price leads; the platform's applies when none is set.
  const own = ownPriceOf(d, service);
  const shown = own ? Number(own) : quoted;

  const services = d.user.partner?.serviceConfigs ?? [];

  // #45 — the slots already taken, so the booking drawer offers only free
  // ones. Day and time only: nothing about WHO booked leaves this route.
  const horizon = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
  const taken = await prisma.appointment.findMany({
    where: { doctorId: d.id, status: "scheduled", deletedAt: null, date: { gte: startOfBaghdadDay(), lt: horizon } },
    select: { date: true, time: true },
  });
  const booked = taken.map((a) => ({ day: baghdadDayKey(a.date), time: a.time }));

  return ok(
    {
      // The `Doctor` shape the existing cards and drawer already render.
      id: d.id,
      partnerId: d.user.partner?.id ?? null,
      // #54 — the clinic's photos and price list, once the admin approved them.
      media: d.user.partner?.id ? await providerMedia(d.user.partner.id) : { photos: [], priceList: null },
      name: d.user.name ?? "",
      specialty: d.specialty?.name ?? "",
      specialtyId: d.specialty?.slug ?? "",
      rating: rating.average,
      /** Ratings actually submitted. */
      reviewCount: rating.count,
      /** `Partner.totalTasks` — COMPLETED TASKS. Nothing in the schema counts
     *  reviews, and this was served as `reviewCount`, which two screens then
     *  printed as «مراجعة» and «من N زائر». Renamed for what it holds. */
    completedTasks: d.user.partner?.totalTasks ?? 0,
      location: d.user.governorate?.name ?? "",
      clinic: d.user.partner?.address ?? "",
      phone: d.user.phone ?? "",
      price: shown === null ? "" : String(shown),
      isAvailable: services.some((s) => s.serviceType === service),
      experience: d.experience === null ? "" : String(d.experience),
      gender: toGender(d.gender),
      image: d.user.image ?? undefined,
      // Profile-only detail the list does not carry.
      services: services.map((s) => ({
        serviceType: s.serviceType,
        name: SERVICE_TYPE_LABELS[s.serviceType] ?? s.serviceType,
      })),
      schedules: d.schedules,
      booked,
    },
    { requestId }
  );
});
