import { liveComplex } from "@/server/services/complex-membership";
import { z } from "zod";
import type { Prisma, ServiceType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { withPublic } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import { quoteService } from "@/server/services/pricing";
import { sellsIn } from "@/server/services/channel-pool";
import { LIVE_SERVICE_STATUSES, SERVICE_TYPE_LABELS } from "@/lib/labels";

/**
 * GET /api/public/offers — العروض الطبية.
 *
 * The card shows a before-and-after price, and BOTH come from `quoteService`,
 * the function the checkout charges with — the provider's own price where they
 * set one, the standing discount, the offer, the contract floor. The card used
 * to compute its own "after" from the platform price, while the checkout
 * applied no offer at all: two prices, neither the one shown.
 *
 * An offer on «كل الخدمات» has no single "before": it is shown by its discount
 * alone, with null prices — unless its provider sells exactly one priced
 * service, and then that is the price. It used to be dropped, so a discount the
 * checkout was already giving was advertised nowhere.
 *
 * #52 — only APPROVED offers are shown (a provider's waits for the admin), and
 * each says what kind of provider runs it, for the owner's chips:
 * «الكل · مجمعات · أطباء · تجميل · مختبرات · صيدليات · أشعة».
 *
 * `expiresInDays` is sent as a number, not a phrase. "يومين" is a rendering
 * decision, and a server that ships prose cannot be localised or re-sorted by
 * the client.
 */

const querySchema = z.object({
  channel: z.enum(["DIRECT", "SANAD", "COMPLEX"]).default("DIRECT"),
  governorate: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
});

/** The owner's chips (#52), in his order. «الكل» is the client's. */
const OFFER_PROVIDER_KINDS = [
  "complex",
  "doctor",
  "cosmetic",
  "lab",
  "pharmacy",
  "radiology",
] as const;
type OfferProviderKind = (typeof OFFER_PROVIDER_KINDS)[number];

/** The specialty the owner calls «تجميل» — «جلدية وتجميل». */
const COSMETIC_SPECIALTY = "dermatology";

/**
 * Which chip an offer falls under. A complex is the partner that owns one; a
 * doctor in «جلدية وتجميل» is تجميل. A platform-wide offer (no provider) has
 * no kind and shows under «الكل» only.
 */
function providerKindOf(
  partner: {
    type: string;
    ownedComplex: { id: string; deletedAt: Date | null } | null;
    user: {
      doctorProfile: { specialty: { slug: string } | null } | null;
    } | null;
  } | null,
): OfferProviderKind | null {
  if (!partner) return null;
  if (liveComplex(partner.ownedComplex)) return "complex";
  switch (partner.type) {
    case "DOCTOR":
      return partner.user?.doctorProfile?.specialty?.slug === COSMETIC_SPECIALTY
        ? "cosmetic"
        : "doctor";
    case "LAB":
      return "lab";
    case "PHARMACY":
      return "pharmacy";
    case "RADIOLOGY":
      return "radiology";
    default:
      return null;
  }
}

export const GET = withPublic(async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { channel, governorate, limit } = parseQuery(
    req.nextUrl.searchParams,
    querySchema,
  );
  const now = new Date();

  const where: Prisma.CampaignWhereInput = {
    isActive: true,
    status: "APPROVED",
    startDate: { lte: now },
    endDate: { gte: now },
    // A NULL channel is a platform-wide campaign — it runs in every storefront.
    AND: [
      { OR: [{ channel }, { channel: null }] },
      // The platform's own offers apply everywhere, so choosing a city keeps
      // them. A provider's is shown only while a patient can reach them here:
      // the card opens their page, which a paused provider does not have.
      {
        OR: [
          { partnerId: null },
          {
            partner: {
              status: "ACTIVE",
              deletedAt: null,
              AND: [sellsIn(channel)],
              ...(governorate ? { governorate: { name: governorate } } : {}),
            },
          },
        ],
      },
    ],
  };

  const rows = await prisma.campaign.findMany({
    where,
    orderBy: [{ endDate: "asc" }],
    take: limit,
    select: {
      id: true,
      name: true,
      description: true,
      discountType: true,
      discountValue: true,
      endDate: true,
      targetServices: true,
      imageUrl: true,
      partner: {
        select: {
          id: true,
          name: true,
          type: true,
          rating: true,
          address: true,
          serviceConfigs: {
            where: { status: { in: [...LIVE_SERVICE_STATUSES] } },
            select: { serviceType: true },
          },
          governorate: { select: { name: true } },
          // A doctor's public profile is keyed by DoctorProfile.id, not by
          // the Partner id — without it an offer card has nowhere to lead.
          user: {
            select: {
              doctorProfile: {
                select: { id: true, specialty: { select: { slug: true } } },
              },
            },
          },
          ownedComplex: { select: { id: true, deletedAt: true } },
        },
      },
    },
  });

  const priced = new Set(
    (
      await prisma.priceConfig.findMany({
        where: { isActive: true },
        select: { serviceType: true },
      })
    ).map((p) => p.serviceType),
  );

  /** The one service whose price the card can honestly show, if there is one. */
  const cards = rows.map((c) => {
    const targets = Array.isArray(c.targetServices)
      ? (c.targetServices as ServiceType[])
      : [];
    const live = c.partner?.serviceConfigs.map((s) => s.serviceType);
    if (targets.length > 0) {
      // A service switched off after the offer was approved: booking refuses it.
      const bookable = live ? targets.filter((t) => live.includes(t)) : targets;
      return { c, targets: bookable, quoted: bookable[0] ?? null, gone: bookable.length === 0 };
    }
    const sold = (live ?? []).filter((s) => priced.has(s));
    return { c, targets, quoted: sold.length === 1 ? sold[0] : null, gone: false };
  }).filter((card) => !card.gone);

  // The checkout's own price for each card: no patient, so no membership or
  // coupon — the price anyone pays.
  const quotes = await Promise.all(
    cards.map(async ({ c, quoted }) => {
      if (!quoted) return null;
      try {
        return await quoteService({
          serviceType: quoted,
          source: channel,
          partnerId: c.partner?.id ?? null,
        });
      } catch {
        return null; // no price for that service — the card cannot show one
      }
    }),
  );

  const data = cards
    .map(({ c, targets, quoted }, i) => {
      const quote = quotes[i];
      const oldPrice = quote ? Number(quote.subtotal) : null;
      const newPrice = quote ? Number(quote.totalAmount) : null;
      const value = Number(c.discountValue);
      const isPercent = c.discountType === "PERCENTAGE";

      // Shown as "خصم N%", so a fixed-amount campaign is converted where there
      // is a price to convert it against, and stays an amount where there is
      // none.
      const discountPercent =
        oldPrice && oldPrice > 0 && newPrice !== null
          ? Math.round(((oldPrice - newPrice) / oldPrice) * 100)
          : isPercent
            ? Math.round(value)
            : null;

      return {
        id: c.id,
        title: c.name,
        description: c.description,
        image: c.imageUrl,
        clinic: c.partner?.name ?? null,
        // Identity of the provider behind the offer. The card was a dead
        // `<div>` — it carried `cursor-pointer` and led nowhere — because the
        // response named the clinic but never said which one it was.
        partnerId: c.partner?.id ?? null,
        partnerType: c.partner?.type ?? null,
        providerKind: providerKindOf(c.partner),
        doctorProfileId: c.partner?.user?.doctorProfile?.id ?? null,
        complexId: liveComplex(c.partner?.ownedComplex)?.id ?? null,
        location: c.partner?.governorate?.name ?? c.partner?.address ?? null,
        /** 0 is "not rated yet", not a bad score — so it is not sent as one. */
        rating: c.partner?.rating ? c.partner.rating : null,
        /** The service the two prices are for; null means «كل الخدمات». */
        serviceType: quoted,
        category: quoted ? (SERVICE_TYPE_LABELS[quoted] ?? quoted) : null,
        allServices: targets.length === 0,
        /** How many more services the offer covers besides the priced one. */
        moreServices: Math.max(0, targets.length - 1),
        oldPrice,
        newPrice,
        discountPercent,
        discountAmount: !quote && !isPercent ? value : null,
        /** What the checkout actually took off that price, and why. */
        applied: quote ? quote.appliedCampaign?.id === c.id : value > 0,
        // Ceil, so an offer with six hours left reads "ينتهي خلال يوم" rather
        // than "0" — which looks expired while it is still live.
        expiresInDays: Math.max(
          0,
          Math.ceil((c.endDate.getTime() - now.getTime()) / 86_400_000),
        ),
        endDate: c.endDate,
      };
    })
    // An offer naming a service that has no price cannot be booked at all.
    .filter((o) => o.allServices || o.oldPrice !== null)
    // An offer that discounts nothing at checkout — outrun by a bigger one, or
    // held up by the provider's contract floor — would advertise a saving
    // the patient never gets.
    .filter(
      (o) =>
        o.applied &&
        (o.newPrice === null || o.oldPrice === null || o.newPrice < o.oldPrice),
    )
    .map(({ applied: _applied, ...card }) => card);

  // The chips, derived from what is actually on offer — a category that filters
  // to nothing is worse than one that is absent.
  const categories = [...new Set(data.map((o) => o.category).filter(Boolean))];

  return ok({ offers: data, categories }, { requestId });
});

export { querySchema as offersQuerySchema };
