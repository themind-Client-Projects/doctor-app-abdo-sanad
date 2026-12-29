import { Prisma, type OrderSource, type ServiceType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { membershipDiscountFor } from "./membership";

/**
 * Price resolution — "إدارة الأسعار" (req L231-238).
 *
 * Two sources of truth previously overlapped with no defined precedence:
 * `PriceConfig` (a global per-service price) and `Contract.minPrices` (a
 * per-partner floor). Nothing consumed either, so an order had no amount at
 * all — which is why the commission engine had nothing to split.
 *
 * The order below is deliberate and documented, because "which discount wins"
 * is exactly the kind of rule that silently diverges between screens.
 */

const D = Prisma.Decimal;
type Decimal = Prisma.Decimal;
const MONEY_DP = 3;

export class PricingError extends Error {
  constructor(
    readonly code:
      | "NO_PRICE"
      | "COUPON_INVALID"
      | "COUPON_EXPIRED"
      | "COUPON_EXHAUSTED"
      | "COUPON_ALREADY_USED"
      | "BELOW_MINIMUM",
    message: string
  ) {
    super(message);
    this.name = "PricingError";
  }
}

export type Quote = {
  serviceType: ServiceType;
  /** Before any discount. */
  subtotal: Decimal;
  discountTotal: Decimal;
  /** What the patient pays, and what the commission engine splits. */
  totalAmount: Decimal;
  currency: string;
  /** The coupon, when it was the discount taken. */
  appliedCoupon: { id: string; code: string; maxUses: number } | null;
  /** A valid coupon was given, but a larger discount applied: it is not spent. */
  couponBeaten: boolean;
  /** What the coupon took off — zero unless it was the discount taken. */
  couponDiscount: Decimal;
  /** What the membership took off — zero when there is none, when the provider
   *  is not in the programme, or when a larger discount applied. Surfaced separately so the checkout can
   *  say "خصم العضوية" rather than folding it into one unexplained number. */
  membershipDiscount: Decimal;
  /** The rate that produced it, for display: "خصم العضوية 10%". */
  membershipPercent: Decimal;
  /** The offer (العروض) that discounted this price, if one did. */
  appliedCampaign: { id: string; name: string } | null;
  /** That offer's own contribution. */
  campaignDiscount: Decimal;
  /** Set when the contract floor raised the price above the discounted one. */
  minimumApplied: boolean;
};

/**
 * Quote a service.
 *
 * Precedence:
 *   1. base price by order source — Sanad and complex orders may be priced
 *      differently from a direct booking
 *      (a round-trip taxi is twice the fare)
 *   2. ONE discount — the largest the booking qualifies for, never a sum (the
 *      owner's ruling, 2026-12-21: «يطبق اكبر خصم واحد فقط ولاتجتمع الخصومات مع
 *      بعضها»). The candidates:
 *        · the service's own standing discount (`PriceConfig.discountPercent`)
 *        · a live, approved offer (العروض) — the provider's own, or the
 *          platform's
 *        · the patient's membership rate, at a provider taking part in the
 *          programme, for a service their package does not mark «غير مشمول»
 *        · a coupon, if supplied and valid
 *   3. the partner's contractual minimum, which acts as a FLOOR — a partner
 *      must never be paid below what their contract guarantees, so a discount
 *      cannot cut into it
 */
export async function quoteService(params: {
  serviceType: ServiceType;
  source?: OrderSource;
  couponCode?: string | null;
  /** Needed to enforce the contract floor and per-user coupon limits. */
  partnerId?: string | null;
  userId?: string | null;
  /** The order being re-priced, whose own coupon redemption is not a prior use. */
  orderId?: string | null;
  /** A taxi's direction — ROUND_TRIP is twice the fare. */
  tripType?: string | null;
}): Promise<Quote> {
  const { serviceType, source = "DIRECT", couponCode, partnerId, userId, orderId } = params;

  const config = await prisma.priceConfig.findUnique({ where: { serviceType } });
  if (!config || !config.isActive) {
    throw new PricingError("NO_PRICE", "لا يوجد سعر معرّف لهذه الخدمة");
  }

  // 1. base by source
  let base =
    source === "SANAD"
      ? (config.sanadPrice ?? config.basePrice)
      : source === "COMPLEX"
        ? (config.complexPrice ?? config.basePrice)
        : config.basePrice;

  // 1b. the doctor's own consultation price (#44), when they set one. It
  // replaces the platform's base in every channel; the discount and the
  // contract floor below still apply to it exactly as to the platform price.
  if (partnerId && serviceType in DOCTOR_PRICE_FIELD) {
    const own = await doctorOwnPrice(partnerId, serviceType);
    if (own) base = own;
  }

  // 1c. «ذهاب وعودة» is two trips at the fare (the owner's ruling, 2026-12-21:
  // «ذهاب واياب ضعف السعر»). One way, or the return alone, is one.
  const trips = serviceType === "TAXI" && params.tripType === "ROUND_TRIP" ? 2 : 1;
  if (trips > 1) base = base.times(trips);

  const percentOfBase = (percent: Decimal) =>
    base.times(percent).dividedBy(100).toDecimalPlaces(MONEY_DP, D.ROUND_DOWN);

  // 2. every discount this booking qualifies for. Only the LARGEST is taken —
  // see `largestDiscount`.
  const standing = config.discountPercent?.greaterThan(0) ? percentOfBase(config.discountPercent) : new D(0);

  // the offer — the best live, approved campaign for this service, in this
  // storefront, run by this provider or by the platform.
  const campaign = await bestCampaign({ serviceType, source, partnerId: partnerId ?? null, base });

  // membership — "نسبة الخصم الأساسية"
  //
  // Gated on the provider taking part: "الخصومات والمزايا متاحة فقط لدى مقدمي
  // الخدمات والمجمعات المشتركين في برنامج وريد وسند". `PartnerChannel` already
  // records exactly that — who is live in which storefront — so participation
  // is read from it rather than from a second flag that could disagree.
  //
  // With no `partnerId` the caller is quoting a service in the abstract (a
  // price list, not a booking), and the rate still applies: refusing it there
  // would advertise one price and charge another.
  //
  // `membershipDiscountFor` itself answers zero for a service the patient's
  // package marks «غير مشمول».
  let membershipRate = new D(0);
  if (userId) {
    const eligible = partnerId ? await participatesInProgramme(partnerId, source) : true;
    if (eligible) membershipRate = await membershipDiscountFor(userId, serviceType);
  }

  // coupon — a code that is wrong, expired or spent is still an error, even
  // when another discount would have won: the patient typed it and is told.
  const coupon = couponCode ? await validateCoupon(couponCode, userId ?? null, orderId ?? null) : null;

  const winner = largestDiscount(
    {
      standing,
      campaign: campaign?.amount ?? new D(0),
      membership: membershipRate.greaterThan(0) ? percentOfBase(membershipRate) : new D(0),
      coupon: !coupon
        ? new D(0)
        : coupon.discountType === "PERCENTAGE"
          ? percentOfBase(coupon.discountValue)
          : coupon.discountValue,
    },
    base
  );

  let discount = winner.amount;
  let total = base.minus(discount);

  // 3. contract floor — agreed per trip, so a round trip's is twice it.
  let minimumApplied = false;
  if (partnerId) {
    const perService = await contractMinimum(partnerId, serviceType);
    const floor = perService ? perService.times(trips) : null;
    if (floor && total.lessThan(floor)) {
      // Clamp to `base`: the floor raises a DISCOUNTED price back up, it must
      // never push the patient above the listed price. Unclamped, a floor
      // greater than base charged more than the advertised price and stored a
      // negative discountTotal.
      total = D.min(floor, base);
      discount = base.minus(total);
      minimumApplied = winner.amount.greaterThan(discount);
    }
  }

  // What the patient really got: the floor may have taken part of it, or all.
  const from = (source: DiscountSource) => (winner.source === source ? discount : new D(0));
  const won = discount.greaterThan(0) ? winner.source : null;

  return {
    serviceType,
    subtotal: base,
    discountTotal: discount,
    totalAmount: total,
    currency: "IQD",
    // Only the discount that was taken is reported — and only a coupon that was
    // taken is redeemed, so one beaten by a larger discount, or by the least
    // the provider's contract allows, is still unused.
    appliedCoupon:
      coupon && won === "coupon" ? { id: coupon.id, code: coupon.code, maxUses: coupon.maxUses } : null,
    couponBeaten: coupon !== null && winner.source !== "coupon",
    couponDiscount: from("coupon"),
    membershipDiscount: from("membership"),
    membershipPercent: won === "membership" ? membershipRate : new D(0),
    appliedCampaign: campaign && won === "campaign" ? { id: campaign.id, name: campaign.name } : null,
    campaignDiscount: from("campaign"),
    minimumApplied,
  };
}

export type DiscountSource = "standing" | "campaign" | "membership" | "coupon";

/**
 * The one discount a booking gets: the largest on offer.
 *
 * «يطبق اكبر خصم واحد فقط ولاتجتمع الخصومات مع بعضها» — the owner, 2026-12-21.
 * They used to add up: 10% standing, a 20% offer, a 10% membership and a 20%
 * coupon took 25,000 down to 10,000; it is now 20,000.
 *
 * On a tie the coupon loses, being the only one the patient spends: a one-use
 * code must not be burnt for a price they were getting anyway. No discount
 * exceeds the price itself.
 */
export function largestDiscount(
  amounts: Record<DiscountSource, Decimal>,
  base: Decimal
): { source: DiscountSource | null; amount: Decimal } {
  let best: { source: DiscountSource | null; amount: Decimal } = { source: null, amount: new D(0) };
  for (const source of ["campaign", "standing", "membership", "coupon"] as const) {
    const amount = D.min(amounts[source], base);
    if (amount.greaterThan(best.amount)) best = { source, amount };
  }
  return best;
}

/**
 * The offer that discounts this price, if any (#52).
 *
 * Live means active, approved, inside its window, in this storefront (or every
 * storefront) and naming this service. A provider's offer applies only at that
 * provider; a platform-wide one (no `partnerId`) applies everywhere. When more
 * than one fits, the patient gets the largest — offers do not stack, since no
 * one advertised the stacked price.
 */
async function bestCampaign(params: {
  serviceType: ServiceType;
  source: OrderSource;
  partnerId: string | null;
  base: Decimal;
}): Promise<{ id: string; name: string; amount: Decimal } | null> {
  const { serviceType, source, partnerId, base } = params;
  const now = new Date();
  const rows = await prisma.campaign.findMany({
    where: {
      isActive: true,
      status: "APPROVED",
      startDate: { lte: now },
      endDate: { gte: now },
      AND: [
        { OR: [{ channel: source }, { channel: null }] },
        { OR: [{ partnerId: null }, ...(partnerId ? [{ partnerId }] : [])] },
        // No services named means every service — the admin screen's own rule
        // («لا تختر شيئاً لشمول كل الخدمات»).
        {
          OR: [
            { targetServices: { array_contains: [serviceType] } },
            { targetServices: { equals: [] } },
          ],
        },
      ],
    },
    select: { id: true, name: true, discountType: true, discountValue: true },
  });

  let best: { id: string; name: string; amount: Decimal } | null = null;
  for (const c of rows) {
    const raw =
      c.discountType === "PERCENTAGE"
        ? base.times(c.discountValue).dividedBy(100).toDecimalPlaces(MONEY_DP, D.ROUND_DOWN)
        : c.discountValue;
    const amount = D.min(raw, base);
    if (amount.greaterThan(0) && (!best || amount.greaterThan(best.amount))) {
      best = { id: c.id, name: c.name, amount };
    }
  }
  return best;
}

/**
 * Is this provider in the وريد وسند programme for this storefront?
 *
 * `PartnerChannel` is that record already — a partner is live per channel, with
 * a status independent of their overall one. Reading it here means the discount
 * follows the same switch operations already use to take a partner in or out of
 * a storefront, instead of a parallel flag that drifts from it.
 */
async function participatesInProgramme(
  partnerId: string,
  source: OrderSource
): Promise<boolean> {
  const channel = await prisma.partnerChannel.findUnique({
    where: { partnerId_channel: { partnerId, channel: source } },
    select: { status: true },
  });
  return channel?.status === "ACTIVE";
}

/** The partner's contractual minimum for a service, if their contract sets one. */
/**
 * «سعر الاستشارة المحدد مسبقاً من قِبل الطبيب في النظام» — owner's answer #44.
 * Which `DoctorProfile` column holds a doctor's own price for each service.
 * Every other service keeps the platform's price.
 */
export const DOCTOR_PRICE_FIELD = {
  IN_PERSON_CONSULT: "inPersonPrice",
  ONLINE_CONSULT: "onlinePrice",
} as const satisfies Partial<Record<ServiceType, string>>;

/** A doctor's own price for this service, read off a profile already loaded. */
export function ownPriceOf(
  profile: { inPersonPrice: Decimal | null; onlinePrice: Decimal | null } | null | undefined,
  serviceType: string
): Decimal | null {
  const field = DOCTOR_PRICE_FIELD[serviceType as keyof typeof DOCTOR_PRICE_FIELD];
  if (!field || !profile) return null;
  const value = profile[field];
  return value && value.greaterThan(0) ? value : null;
}

/** The same, from the doctor's `Partner.id` — the id an order carries. */
async function doctorOwnPrice(partnerId: string, serviceType: ServiceType): Promise<Decimal | null> {
  const partner = await prisma.partner.findUnique({
    where: { id: partnerId },
    select: { type: true, user: { select: { doctorProfile: { select: { inPersonPrice: true, onlinePrice: true } } } } },
  });
  if (partner?.type !== "DOCTOR") return null;
  return ownPriceOf(partner.user.doctorProfile, serviceType);
}

export async function contractMinimum(
  partnerId: string,
  serviceType: ServiceType
): Promise<Decimal | null> {
  const contract = await prisma.contract.findUnique({
    where: { partnerId },
    select: { minPrices: true, isActive: true, endDate: true },
  });

  if (!contract?.isActive || contract.endDate < new Date()) return null;

  // minPrices is a Json object keyed by ServiceType member name.
  const prices = contract.minPrices as Record<string, unknown> | null;
  const raw = prices?.[serviceType];
  if (raw === undefined || raw === null) return null;

  // minPrices is a free-form Json column with no validation on write, so a
  // value like "n/a" is possible. `new Decimal()` THROWS on unparseable input
  // rather than yielding NaN, which made every /price call for that partner a
  // 500 — the isFinite() check below could never run.
  try {
    const value = new D(String(raw));
    return value.isFinite() && value.greaterThan(0) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Validate a coupon without consuming it.
 *
 * @throws {PricingError}
 */
export async function validateCoupon(code: string, userId: string | null, forOrderId: string | null = null) {
  const coupon = await prisma.coupon.findUnique({
    where: { code: code.trim().toUpperCase() },
  });
  // The order's own existing redemption of this coupon (a re-price) counts
  // neither as the patient's prior use nor against the cap: it is released and
  // taken again in the same transaction.
  const own =
    forOrderId && coupon
      ? await prisma.couponRedemption.findFirst({ where: { couponId: coupon.id, orderId: forOrderId }, select: { id: true } })
      : null;

  if (!coupon || !coupon.isActive) {
    throw new PricingError("COUPON_INVALID", "كوبون غير صالح");
  }
  if (coupon.expiresAt < new Date()) {
    throw new PricingError("COUPON_EXPIRED", "انتهت صلاحية الكوبون");
  }
  // maxUses 0 means unlimited.
  if (!own && coupon.maxUses > 0 && coupon.usedCount >= coupon.maxUses) {
    throw new PricingError("COUPON_EXHAUSTED", "تم استنفاد هذا الكوبون");
  }
  if (userId) {
    const already = await prisma.couponRedemption.findUnique({
      where: { couponId_userId: { couponId: coupon.id, userId } },
    });
    if (already && !own) {
      throw new PricingError("COUPON_ALREADY_USED", "لقد استخدمت هذا الكوبون مسبقاً");
    }
  }

  return coupon;
}

/**
 * Consume a coupon.
 *
 * The unique (couponId, userId) pair makes a concurrent double-redemption a
 * database error rather than a race, and `usedCount` is finally incremented —
 * it was previously never touched, so `maxUses` could not be enforced.
 */
export async function redeemCoupon(
  params: {
    couponId: string;
    userId: string;
    orderId?: string | null;
    amount: Decimal;
    /** Needed to re-check the cap atomically. 0 means unlimited. */
    maxUses: number;
  },
  /** Runs inside a caller's transaction when supplied, so pricing stays atomic. */
  client: Prisma.TransactionClient | typeof prisma = prisma
) {
  const run = async (tx: Prisma.TransactionClient) => {
    const redemption = await tx.couponRedemption.create({
      data: {
        couponId: params.couponId,
        userId: params.userId,
        orderId: params.orderId ?? null,
        amount: params.amount,
      },
    });

    // Enforce maxUses INSIDE the transaction. validateCoupon's check happens
    // earlier and per-user, so N different patients priced concurrently all
    // passed it and all redeemed a coupon budgeted for one.
    const claimed = await tx.coupon.updateMany({
      where: {
        id: params.couponId,
        OR: [{ maxUses: 0 }, { usedCount: { lt: params.maxUses } }],
      },
      data: { usedCount: { increment: 1 } },
    });
    if (claimed.count === 0) {
      throw new PricingError("COUPON_EXHAUSTED", "تم استنفاد هذا الكوبون");
    }

    return redemption;
  };

  return "$transaction" in client ? client.$transaction(run) : run(client as Prisma.TransactionClient);
}

/**
 * What a LIST shows for a consultation, from rows it has already read.
 *
 * `quoteService` for one provider asks several questions of the database, too
 * many to ask for a hundred cards. This keeps to what the admin edits on the
 * price itself — the channel's price, the switch, the standing discount — and
 * the doctor's own price. An offer or the patient's membership can only make
 * the booking cheaper, and the booking screen shows that figure.
 */
export function listedPrice(
  config: {
    basePrice: Decimal;
    sanadPrice: Decimal | null;
    complexPrice: Decimal | null;
    discountPercent: Decimal | null;
    isActive: boolean;
  } | null,
  source: OrderSource,
  own: Decimal | null
): Decimal | null {
  if (!config?.isActive) return null;
  const base =
    own ??
    (source === "SANAD" ? config.sanadPrice : source === "COMPLEX" ? config.complexPrice : null) ??
    config.basePrice;
  const off = config.discountPercent?.greaterThan(0)
    ? base.times(config.discountPercent).dividedBy(100).toDecimalPlaces(MONEY_DP, D.ROUND_DOWN)
    : new D(0);
  return base.minus(off);
}
