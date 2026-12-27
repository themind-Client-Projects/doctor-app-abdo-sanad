import { completedOrdersOf } from "@/server/services/platform-figures";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { providerMedia } from "@/server/services/stored-files";
import { baghdadDayKey, startOfBaghdadDay } from "@/lib/time";
import { PricingError, quoteService } from "@/server/services/pricing";
import { sellsIn } from "@/server/services/channel-pool";
import { withPublic } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { publicPhone } from "@/lib/phone";
import { freeDays } from "@/lib/doctor-slots";
import { parseQuery } from "@/lib/validation";
import { LIVE_SERVICE_STATUSES, SERVICE_TYPE_LABELS } from "@/lib/labels";
import { readPartnerRating } from "@/server/services/partner-rating";

type Ctx = { params: Promise<{ id: string }> };
type Consult = "IN_PERSON_CONSULT" | "ONLINE_CONSULT";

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
          AND: [sellsIn(channel)],
        },
      },
    },
    select: {
      id: true,
      experience: true,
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
              // «إدارة الشركاء» edits these on `Partner`; the account's own
              // values are only the fallback — as the list sibling reads them.
              name: true,
              phone: true,
              governorate: { select: { name: true } },
              rating: true,
              address: true,
              serviceConfigs: {
                where: { status: { in: [...LIVE_SERVICE_STATUSES] } },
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

  // Both consultations, because the profile offers the choice between them, and
  // both from `quoteService` — what the booking will charge anyone. Reading the
  // price table here left out what the admin edits beside the price: a standing
  // discount was never shown, and a switched-off service still had a fee.
  const partnerId = d.user.partner?.id ?? null;
  const priceOf = async (type: Consult): Promise<number | null> => {
    try {
      const quote = await quoteService({ serviceType: type, source: channel, partnerId });
      return Number(quote.totalAmount);
    } catch (error) {
      if (error instanceof PricingError && error.code === "NO_PRICE") return null;
      throw error;
    }
  };
  const [inPerson, online] = await Promise.all([priceOf("IN_PERSON_CONSULT"), priceOf("ONLINE_CONSULT")]);
  const prices: Record<Consult, number | null> = { IN_PERSON_CONSULT: inPerson, ONLINE_CONSULT: online };
  const shown = prices[service];

  const services = d.user.partner?.serviceConfigs ?? [];

  const phone = publicPhone(d.user.partner?.phone || d.user.phone);

  // #45 — the slots already taken, so the booking drawer offers only free
  // ones. Day and time only: nothing about WHO booked leaves this route.
  const horizon = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
  const taken = await prisma.appointment.findMany({
    where: { doctorId: d.id, status: "scheduled", deletedAt: null, date: { gte: startOfBaghdadDay(), lt: horizon } },
    select: { date: true, time: true },
  });
  // `time` is free text: a «9:00» typed at the desk is the 09:00 slot, and
  // unpadded it matched none, so the slot stayed on offer.
  const booked = taken.map((a) => ({
    day: baghdadDayKey(a.date),
    time: a.time.trim().replace(/^(\d):/, "0$1:"),
  }));

  return ok(
    {
      // The `Doctor` shape the existing cards and drawer already render.
      id: d.id,
      partnerId: d.user.partner?.id ?? null,
      // #54 — the clinic's photos and price list, once the admin approved them.
      media: d.user.partner?.id ? await providerMedia(d.user.partner.id) : { photos: [], priceList: null },
      name: d.user.partner?.name || d.user.name || "",
      specialty: d.specialty?.name ?? "",
      specialtyId: d.specialty?.slug ?? "",
      rating: rating.average,
      /** Ratings actually submitted. */
      reviewCount: rating.count,
      /** Orders really completed. */
      completedTasks: partnerId ? ((await completedOrdersOf([partnerId])).get(partnerId) ?? 0) : 0,
      location: d.user.partner?.governorate?.name ?? d.user.governorate?.name ?? "",
      clinic: d.user.partner?.address ?? "",
      phone,
      price: shown === null ? "" : String(shown),
      /** The same fee as money is sent everywhere else: a number, or null. */
      fee: shown,
      isAvailable: services.some((s) => s.serviceType === service),
      experience: d.experience === null ? "" : String(d.experience),
      gender: toGender(d.gender),
      image: d.user.image ?? undefined,
      // Profile-only detail the list does not carry.
      services: services.map((s) => ({
        serviceType: s.serviceType,
        name: SERVICE_TYPE_LABELS[s.serviceType] ?? s.serviceType,
        /** Null for anything not booked by appointment here, or not priced. */
        price:
          s.serviceType === "IN_PERSON_CONSULT" || s.serviceType === "ONLINE_CONSULT"
            ? prices[s.serviceType]
            : null,
      })),
      schedules: d.schedules,
      booked,
      /** The days still bookable and their free half-hours — what to offer. */
      availability: freeDays(d.schedules, booked),
    },
    { requestId }
  );
});

export { querySchema as publicDoctorQuerySchema };
