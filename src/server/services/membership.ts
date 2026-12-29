import { Prisma, type ServiceType } from "@prisma/client";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { formatCurrency, formatDate } from "@/lib/format";
import { logAction } from "./audit";
import { InsufficientBalance, creditWallet, debitWallet } from "./patient-wallet";

/**
 * عضويات وريد وسند — buying one, holding one, and spending from it.
 *
 * There is no payment gateway. The admin credits a patient's wallet by hand
 * (`POST /api/patients/[id]/wallet`), and a membership is bought out of that
 * balance. That is not a stopgap shape: the wallet already refuses to overdraw
 * inside its own UPDATE predicate, so "can this patient afford it" is answered
 * by the same mechanism that answers it for every order. When a gateway does
 * arrive it tops the wallet up and nothing here changes.
 *
 * Three rules decide everything below:
 *
 *   1. A membership NEVER reads its terms back through the plan. Price,
 *      discount and every allowance are copied at purchase. The admin edits
 *      plans; a patient keeps the deal they bought.
 *   2. One active membership per patient. Buying again while one runs extends
 *      it rather than stacking a second discount.
 *   3. Spending an allowance is a conditional UPDATE, never read-then-write.
 */

const D = Prisma.Decimal;

/**
 * How a membership's two movements are worded in the patient's ledger. The
 * owner's revenue reads them back by it: `pricePaid` knows neither a refund nor
 * when a renewal was paid.
 */
export const MEMBERSHIP_PAYMENT_TEXT = "اشتراك ";
export const MEMBERSHIP_REFUND_TEXT = "استرداد عضوية ";

export class MembershipError extends Error {
  constructor(
    readonly code:
      | "PLAN_NOT_FOUND"
      | "PLAN_COMING_SOON"
      | "PLAN_INACTIVE"
      | "ALREADY_MEMBER"
      | "PRICE_CHANGED"
      | "KEY_REUSED"
      | "REFUND_TOO_LARGE",
    message: string
  ) {
    super(message);
    this.name = "MembershipError";
  }
}

/** The three states the client's card draws per row. */
export const BENEFIT_STATES = ["AVAILABLE", "SUSPENDED", "LOCKED"] as const;
export type BenefitState = (typeof BENEFIT_STATES)[number];

export const BENEFIT_STATE_LABELS: Record<BenefitState, string> = {
  AVAILABLE: "متاح",
  SUSPENDED: "معلق",
  LOCKED: "غير مشمول",
};

/* --------------------------------- reading -------------------------------- */

/** Everything a plan card needs, ordered as the card prints it. */
export const PLAN_INCLUDE = {
  benefits: { orderBy: { sortOrder: "asc" } },
} as const satisfies Prisma.HealthPlanInclude;

export const MEMBERSHIP_INCLUDE = {
  entitlements: { orderBy: { sortOrder: "asc" } },
} as const satisfies Prisma.MembershipInclude;

/**
 * The patient's live membership, or null.
 *
 * Filtered on `expiresAt` rather than on `status`, because a membership expires
 * by the passage of time and nothing runs to rewrite the column at that moment.
 * Trusting `status` alone would keep honouring a discount for as long as no job
 * happened to sweep it.
 */
export async function activeMembershipFor(userId: string, at: Date = new Date()) {
  return prisma.membership.findFirst({
    where: { userId, status: "ACTIVE", expiresAt: { gt: at } },
    include: MEMBERSHIP_INCLUDE,
    orderBy: { expiresAt: "desc" },
  });
}

/**
 * The line of the card that covers a service the card does not name itself.
 *
 * A package prints eight lines, and some name a whole kind of service: «التحاليل
 * والمختبرات» is the lab test, the test at home and the home blood draw alike.
 * A card that says that line is «غير مشمول» says it for all three.
 */
const CARD_LINE: Partial<Record<ServiceType, ServiceType>> = {
  HOME_LAB_TEST: "LAB_TEST",
  HOME_BLOOD_DRAW: "LAB_TEST",
  MEDICINE_DELIVERY: "PHARMACY_DISPENSE",
  NURSING: "HOME_VISIT",
};

/** Does this package mark the service «غير مشمول»? Its own line decides first. */
export function isLockedFor(
  lines: { serviceType: ServiceType | null; state: string }[],
  serviceType: ServiceType
): boolean {
  const line =
    lines.find((l) => l.serviceType === serviceType) ??
    lines.find((l) => l.serviceType !== null && l.serviceType === CARD_LINE[serviceType]);
  return line?.state === "LOCKED";
}

/**
 * The discount an active membership grants on a service, as a percentage, or
 * zero — always zero for one the package marks «غير مشمول» (the owner's ruling,
 * 2026-12-21: «لايطبق خصم العضوية على الخدمات المكتوب عليها غير مشمول»). «معلق»
 * keeps the discount until he rules on it.
 *
 * Read from the MEMBERSHIP, never from the plan it came from — see rule 1.
 * Returns a plain Decimal so `quoteService` can stay the only place that knows
 * how discounts combine.
 */
export async function membershipDiscountFor(
  userId: string | null | undefined,
  serviceType: ServiceType,
  at: Date = new Date()
): Promise<Prisma.Decimal> {
  if (!userId) return new D(0);
  const membership = await prisma.membership.findFirst({
    where: { userId, status: "ACTIVE", expiresAt: { gt: at } },
    select: { discountPercent: true, entitlements: { select: { serviceType: true, state: true } } },
    orderBy: { expiresAt: "desc" },
  });
  if (!membership || isLockedFor(membership.entitlements, serviceType)) return new D(0);
  return membership.discountPercent;
}

/* -------------------------------- buying ---------------------------------- */

export type PurchaseResult = {
  membership: Prisma.MembershipGetPayload<{ include: typeof MEMBERSHIP_INCLUDE }>;
  /** Balance after the debit, so the client does not have to refetch. Null for
   *  an owner's grant, which takes nothing from the wallet. */
  walletBalance: Prisma.Decimal | null;
  /** True when this extended a membership the patient already held. */
  renewed: boolean;
};

/**
 * Buy a membership out of the wallet.
 *
 * Atomic end to end: the debit, the membership and its allowances are one
 * transaction, so there is no interval in which the patient has been charged
 * and holds nothing.
 *
 * @throws {MembershipError} the plan cannot be sold
 * @throws {InsufficientBalance} the wallet cannot cover it — the caller turns
 *         this into a 422 carrying the shortfall, because "add money and try
 *         again" is a different instruction from "this failed".
 */
export async function purchaseMembership(params: {
  userId: string;
  planId: string;
  /**
   * The owner granting it free — a comp, a staff benefit, a goodwill gesture.
   *
   * The SAME path as a purchase, deliberately: a grant has to obey every rule a
   * sale does — the snapshot, one membership at a time, renewal extending from
   * the end — and a second code path is where those rules would quietly drift.
   * The only differences are that no money moves, the price recorded is zero,
   * and the owner's name goes in the audit log.
   */
  grantedBy?: string;
  /** The price the patient was shown. Refused when the plan's has moved since. */
  acceptedPrice?: number;
  /**
   * Made by the screen, once for each confirmation. It becomes the debit's id,
   * so the same purchase sent again — the answer was lost on its way back —
   * finds the first and takes nothing.
   */
  key?: string;
}): Promise<PurchaseResult> {
  return prisma.$transaction(async (tx) => {
    // One purchase per patient at a time. Re-reading inside the transaction
    // was not enough at READ COMMITTED: two taps both saw "no membership",
    // both debited, and two ACTIVE memberships were created — or, on renewal,
    // both read the same end date, so the patient paid twice and gained one
    // period. The lock serialises them; the second then sees the first.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`membership:${params.userId}`}))`;
    const now = new Date();

    // Before anything about the plan: what was bought stays bought, whatever
    // has happened to its price since.
    const repeated = params.key ? await boughtWith(tx, params.key, params) : null;
    if (repeated) return repeated;

    // Read here, so the price compared is the price debited.
    const plan = await tx.healthPlan.findUnique({ where: { id: params.planId }, include: PLAN_INCLUDE });
    if (!plan) throw new MembershipError("PLAN_NOT_FOUND", "الباقة غير موجودة");
    if (!plan.isActive) throw new MembershipError("PLAN_INACTIVE", "هذه الباقة غير متاحة حالياً");
    if (plan.isComingSoon) {
      // Refused here, not only hidden in the UI: the card is deliberately shown
      // with "متوفر قريباً", so its id is public and any client can post it.
      throw new MembershipError("PLAN_COMING_SOON", "هذه الباقة ستتوفر قريباً");
    }
    if (params.acceptedPrice !== undefined && !plan.price.equals(params.acceptedPrice)) {
      throw new MembershipError("PRICE_CHANGED", "تغيّر سعر الباقة — راجع السعر الجديد ثم أكّد");
    }

    // Re-read inside the transaction, after the lock.
    const existing = await tx.membership.findFirst({
      where: { userId: params.userId, status: "ACTIVE", expiresAt: { gt: now } },
      orderBy: { expiresAt: "desc" },
      select: { id: true, planId: true, planName: true, expiresAt: true },
    });

    // Buying a DIFFERENT package while one runs is refused rather than merged.
    //
    // Merging would have to answer questions nobody has decided: does the new
    // discount replace the old one or win only where it is larger, and do the
    // remaining visits carry across? Superseding instead would silently forfeit
    // days already paid for. Refusing costs the patient one message and leaves
    // the money decision with the admin, who can refund by hand.
    if (existing && existing.planId !== plan.id) {
      throw new MembershipError(
        "ALREADY_MEMBER",
        // Read by the patient buying, or by the owner granting.
        params.grantedBy !== undefined
          ? `لدى المريض عضوية «${existing.planName}» سارية حتى ${formatDate(existing.expiresAt)} — ` +
            `أنهِها أو انتظر انتهاءها قبل منح باقة أخرى`
          : `لديك عضوية «${existing.planName}» سارية حتى ${formatDate(existing.expiresAt)} — ` +
            `يمكنك تجديدها أو انتظار انتهائها قبل الاشتراك بباقة أخرى`
      );
    }

    const granted = params.grantedBy !== undefined;

    // A grant moves no money. A free plan (price 0) cannot be debited either —
    // `debitWallet` refuses a zero amount — so it is treated the same way.
    const wallet =
      granted || plan.price.lte(0)
        ? null
        : await debitWallet(
            {
              userId: params.userId,
              amount: plan.price,
              description: `${MEMBERSHIP_PAYMENT_TEXT}${plan.name}`,
              key: params.key,
            },
            tx
          );

    /** After the row exists, so the log can point at it. */
    const logGrant = async (membershipId: string) => {
      if (!granted) return;
      const patient = await tx.user.findUnique({ where: { id: params.userId }, select: { name: true, phone: true } });
      await logAction(
        {
          userId: params.grantedBy!,
          action: existing ? `تمديد عضوية مجاناً — ${plan.name}` : `منح عضوية مجانية — ${plan.name}`,
          entityType: "membership",
          entityId: membershipId,
          subject: patient?.name ?? patient?.phone,
          details: { patientId: params.userId, planCode: plan.code },
        },
        tx
      );
    };

    // ── Renewal: one row, a longer period, more visits ─────────────────────
    if (existing) {
      // Extended from the END of the current period, not from today, so buying
      // early never throws away days already paid for.
      const expiresAt = addDays(existing.expiresAt, plan.durationDays);

      await tx.membership.update({
        where: { id: existing.id },
        // What the membership has cost in all — the cap on any refund — grows
        // with each paid renewal; it stayed at the first period's price.
        data: { expiresAt, ...(wallet ? { pricePaid: { increment: plan.price } } : {}) },
      });

      // Allowances add up rather than reset: a patient who renews mid-period
      // keeps the visits they have not used.
      for (const benefit of plan.benefits) {
        if (benefit.quota === null || benefit.serviceType === null) continue;
        await tx.membershipEntitlement.updateMany({
          where: { membershipId: existing.id, serviceType: benefit.serviceType },
          data: { quota: { increment: benefit.quota } },
        });
      }

      await logGrant(existing.id);
      await notifyMembership(tx, params.userId, plan.name, expiresAt, true);

      return {
        membership: await tx.membership.findUniqueOrThrow({
          where: { id: existing.id },
          include: MEMBERSHIP_INCLUDE,
        }),
        walletBalance: wallet?.balance ?? null,
        renewed: true,
      };
    }

    // ── First purchase ────────────────────────────────────────────────────
    const expiresAt = addDays(now, plan.durationDays);

    const membership = await tx.membership.create({
      data: {
        userId: params.userId,
        planId: plan.id,
        // Snapshots — see rule 1. Read back through `plan` and an admin's price
        // edit would silently rewrite what this patient was sold.
        planName: plan.name,
        // What was actually PAID — zero for a grant, so revenue reports count
        // money received and not the list price of memberships given away.
        pricePaid: granted ? new D(0) : plan.price,
        discountPercent: plan.discountPercent,
        startsAt: now,
        expiresAt,
        status: "ACTIVE",
        transactionId: wallet?.transactionId ?? null,
        entitlements: {
          create: plan.benefits.map((benefit) => ({
            serviceType: benefit.serviceType,
            label: benefit.label,
            quota: benefit.quota,
            state: benefit.state,
            sortOrder: benefit.sortOrder,
          })),
        },
      },
      include: MEMBERSHIP_INCLUDE,
    });

    await logGrant(membership.id);
    await notifyMembership(tx, params.userId, plan.name, expiresAt, false);

    return { membership, walletBalance: wallet?.balance ?? null, renewed: false };
  }, TX_OPTIONS);
}

/** The purchase this key already paid for, answered as it was the first time. */
async function boughtWith(
  tx: Prisma.TransactionClient,
  key: string,
  { userId, planId }: { userId: string; planId: string }
): Promise<PurchaseResult | null> {
  const paid = await tx.patientTransaction.findUnique({ where: { id: key }, include: { wallet: true } });
  if (!paid) return null;
  const membership =
    paid.wallet.userId === userId && paid.type === "DEBIT" && paid.description?.startsWith(MEMBERSHIP_PAYMENT_TEXT)
      ? await tx.membership.findFirst({ where: { userId, planId }, orderBy: { createdAt: "desc" }, include: MEMBERSHIP_INCLUDE })
      : null;
  if (!membership) {
    throw new MembershipError("KEY_REUSED", "سُجّلت عملية مختلفة بهذا النموذج — أغلقه وافتحه من جديد");
  }
  // Only a first purchase leaves its debit on the membership.
  return { membership, walletBalance: paid.wallet.balance, renewed: membership.transactionId !== key };
}

function notifyMembership(
  tx: Prisma.TransactionClient,
  userId: string,
  planName: string,
  expiresAt: Date,
  renewed: boolean
) {
  return tx.notification.create({
    data: {
      userId,
      title: renewed ? "تم تجديد عضويتك" : "تم تفعيل عضويتك",
      body: `${planName} — سارية حتى ${formatDate(expiresAt)}`,
      type: "membership",
    },
  });
}

/**
 * End a membership NOW, on the owner's decision — with or without money back.
 *
 * Replaces a patient-side `cancelMembership` that was never called and whose
 * own comment contradicted what it did: it promised the patient kept their
 * benefits until the period lapsed, but set `status: CANCELLED`, which
 * `activeMembershipFor` stops honouring immediately. Memberships here do not
 * auto-renew — each period is bought out of the wallet — so there is no
 * renewal to cancel, and the only real operation is this one.
 *
 * The refund, when given, goes back to the WALLET the membership was paid
 * from, in the same transaction as the termination. It is capped at what the
 * patient actually paid: a comp membership (pricePaid 0) cannot be "refunded"
 * into money the platform never received.
 *
 * @throws {MembershipError} no such live membership, or refund above the price
 */
export async function terminateMembership(params: {
  membershipId: string;
  adminId: string;
  reason: string;
  refundAmount?: number;
}) {
  return prisma.$transaction(async (tx) => {
    const membership = await tx.membership.findFirst({
      where: { id: params.membershipId, status: "ACTIVE" },
      select: { id: true, userId: true, planName: true, pricePaid: true, expiresAt: true, user: { select: { name: true, phone: true } } },
    });
    if (!membership) {
      throw new MembershipError("PLAN_NOT_FOUND", "العضوية غير موجودة أو منتهية مسبقاً");
    }

    const refund = new D(params.refundAmount ?? 0);
    if (refund.lt(0) || refund.gt(membership.pricePaid)) {
      throw new MembershipError(
        "REFUND_TOO_LARGE",
        `الاسترداد لا يتجاوز المبلغ المدفوع (${formatCurrency(membership.pricePaid.toString())})`
      );
    }

    const now = new Date();
    // Claimed under its ACTIVE condition: an admin's double submit found the
    // same ACTIVE row twice and refunded twice.
    const claim = await tx.membership.updateMany({
      where: { id: membership.id, status: "ACTIVE" },
      data: { status: "CANCELLED" },
    });
    if (claim.count === 0) {
      throw new MembershipError("PLAN_NOT_FOUND", "العضوية غير موجودة أو منتهية مسبقاً");
    }
    const updated = await tx.membership.update({
      where: { id: membership.id },
      // `expiresAt` moves to now as well as the status: the date is what every
      // reader filters on, so the two cannot be allowed to disagree.
      data: {
        status: "CANCELLED",
        cancelledAt: now,
        expiresAt: membership.expiresAt < now ? membership.expiresAt : now,
      },
      include: MEMBERSHIP_INCLUDE,
    });

    if (refund.gt(0)) {
      await creditWallet(
        {
          userId: membership.userId,
          amount: refund,
          reason: "REFUND",
          description: `${MEMBERSHIP_REFUND_TEXT}${membership.planName}`,
        },
        tx
      );
    }

    await logAction(
      {
        userId: params.adminId,
        action: `إنهاء عضوية — ${membership.planName}`,
        entityType: "membership",
        entityId: membership.id,
        subject: membership.user.name ?? membership.user.phone,
        details: { reason: params.reason, refund: refund.toString(), patientId: membership.userId },
      },
      tx
    );

    await tx.notification.create({
      data: {
        userId: membership.userId,
        title: "تم إنهاء عضويتك",
        body:
          refund.gt(0)
            ? `${membership.planName} — أُعيد ${formatCurrency(refund.toString())} إلى محفظتك`
            : membership.planName,
        type: "membership",
      },
    });

    return { membership: updated, refunded: refund };
  }, TX_OPTIONS);
}

/* -------------------------------- spending -------------------------------- */

export type ConsumeResult =
  | { consumed: true; remaining: number | null; entitlementId: string }
  | { consumed: false; reason: "no_membership" | "not_covered" | "exhausted" };

/**
 * Spend one use of a service against the patient's membership.
 *
 * The guard is in the WHERE clause — `used < quota` — so two bookings placed at
 * the same instant cannot both spend the last visit. An unlimited entitlement
 * (`quota: null`) still increments, because "how many times was this used" is
 * worth knowing even where it is not capped.
 *
 * Returns rather than throws: a patient with no membership, or one whose
 * package does not cover radiology, is booking normally at full price — an
 * ordinary outcome, not an error.
 */
export async function consumeEntitlement(params: {
  userId: string;
  serviceType: ServiceType;
  at?: Date;
}): Promise<ConsumeResult> {
  const membership = await activeMembershipFor(params.userId, params.at ?? new Date());
  if (!membership) return { consumed: false, reason: "no_membership" };

  const entitlement = membership.entitlements.find(
    (e) => e.serviceType === params.serviceType
  );
  if (!entitlement || entitlement.state !== "AVAILABLE") {
    return { consumed: false, reason: "not_covered" };
  }

  const { count } = await prisma.membershipEntitlement.updateMany({
    where: {
      id: entitlement.id,
      // `quota: null` is unlimited, so it has no ceiling to test against.
      ...(entitlement.quota === null ? {} : { used: { lt: entitlement.quota } }),
    },
    data: { used: { increment: 1 } },
  });

  if (count === 0) return { consumed: false, reason: "exhausted" };

  return {
    consumed: true,
    // Kept on the booking, so a cancellation gives this use back.
    entitlementId: entitlement.id,
    remaining: entitlement.quota === null ? null : entitlement.quota - entitlement.used - 1,
  };
}

/* --------------------------------- shared --------------------------------- */

/**
 * Add whole days without drifting across a DST change.
 *
 * Baghdad has no DST, but `setDate` on a Date is the idiom that breaks
 * elsewhere, and a membership's last day is a commercial promise.
 */
export function addDays(from: Date, days: number): Date {
  return new Date(from.getTime() + days * 24 * 60 * 60 * 1000);
}

export { InsufficientBalance };
