import type { Prisma } from "@prisma/client";
import { prisma, TX_OPTIONS } from "@/lib/prisma";
import { KIND_SERVICE, type ReferralKind } from "@/server/services/referral-forms";
import { CASH_DUE_DAYS, TIMELINE_STEPS, priceOrder } from "@/server/services/orders";
import { settleOrder } from "@/server/services/commission";

/**
 * #28 — «نحتاج تفعيل نسبة داخلية (مثال: طبيب أحال مريضاً إلى مختبر أو أشعة نفس
 * المجمع)». A referral inside a complex never became an order, so the lab's
 * work on a referred patient was never billed and the referring doctor's share
 * had nothing to be paid from.
 *
 * Now, for a lab or radiology centre:
 *   - «استلمت» opens an order for that centre, carrying the referring doctor as
 *     `referringPartnerId`, priced like any order;
 *   - finishing the referral (the result sent) is the centre's «مكتمل»: it
 *     confirms the patient's cash (#38), the order completes as PAID with the
 *     whole amount a Debt on the centre, and settlement pays the referrer the
 *     complex's rate out of the centre's share;
 *   - undoing «استلمت» within its window cancels the order it opened.
 *
 * A pharmacy or a doctor receiving a referral is unchanged — the owner's
 * example names the lab and radiology only.
 */

const BILLED_RECIPIENTS = ["LAB", "RADIOLOGY"] as const;
const SLOT = { LAB: "assignedLabId", RADIOLOGY: "assignedRadiologyId" } as const;

export class ReferralBillingError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "ReferralBillingError";
  }
}

type Billable = {
  id: string;
  kind: string;
  orderId: string | null;
  patientId: string;
  patientName: string;
  patientPhone: string;
  serviceType: string | null;
  title: string | null;
  fromPartnerId: string;
  toPartnerId: string;
  toPartner: { type: string };
};

async function load(tx: Prisma.TransactionClient, referralId: string): Promise<Billable | null> {
  return tx.complexReferral.findUnique({
    where: { id: referralId },
    select: {
      id: true,
      kind: true,
      orderId: true,
      patientId: true,
      patientName: true,
      patientPhone: true,
      serviceType: true,
      title: true,
      fromPartnerId: true,
      toPartnerId: true,
      toPartner: { select: { type: true } },
    },
  }) as Promise<Billable | null>;
}

const billable = (r: Billable) => (BILLED_RECIPIENTS as readonly string[]).includes(r.toPartner.type);

/**
 * «استلمت» — open the order. Inside the caller's transaction, so the referral
 * moving and its order appearing are one event. Returns the new order's id
 * (to price once the transaction commits), or null when nothing is billed.
 */
export async function openReferralOrder(
  tx: Prisma.TransactionClient,
  referralId: string,
  actorUserId: string
): Promise<string | null> {
  const r = await load(tx, referralId);
  if (!r || !billable(r) || r.orderId) return null;

  const now = new Date();
  const serviceType = (r.serviceType ?? KIND_SERVICE[r.kind as ReferralKind] ?? "LAB_TEST") as Prisma.OrderCreateInput["serviceType"];
  const steps = TIMELINE_STEPS.filter((s) => s.step <= 3);
  const order = await tx.order.create({
    data: {
      patientId: r.patientId,
      patientName: r.patientName,
      patientPhone: r.patientPhone,
      serviceType,
      status: "ASSIGNED",
      // A referral inside a complex — priced at the complex's prices.
      source: "COMPLEX",
      notes: r.title ? `إحالة: ${r.title}` : "إحالة داخل المجمع",
      [SLOT[r.toPartner.type as keyof typeof SLOT]]: r.toPartnerId,
      referringPartnerId: r.fromPartnerId,
      intake: { fromReferralId: r.id },
      timeline: {
        create: steps.map((s) => ({
          step: s.step,
          title: s.title,
          completedAt: now,
          completedBy: actorUserId,
        })),
      },
    },
    select: { id: true },
  });
  const n = await tx.complexReferral.updateMany({
    where: { id: r.id, orderId: null },
    data: { orderId: order.id },
  });
  if (n.count === 0) throw new ReferralBillingError(409, "تغيّرت الإحالة للتو — حدّث الصفحة");
  return order.id;
}

/** Price the order a referral opened — after its transaction commits. Best effort. */
export async function priceReferralOrder(orderId: string | null): Promise<string | null> {
  if (!orderId) return null;
  try {
    await priceOrder({ orderId });
    return null;
  } catch (error) {
    // Left unpriced, it is visible to operations, who can price it; the
    // referral itself is never blocked by a missing price.
    return error instanceof Error ? error.message : "تعذّر تسعير طلب الإحالة";
  }
}

/**
 * Before a referral is finished: what does completing its order need? Checked
 * BEFORE the referral moves, so a missing confirmation refuses the whole step.
 */
export async function checkReferralCompletion(referralId: string, cashReceived: boolean) {
  const r = await load(prisma, referralId);
  if (!r || !billable(r)) return;
  // Finished straight from «sent»: the order opens and is priced in the same
  // step, so the cash must be confirmed now.
  if (!r.orderId) {
    if (!cashReceived) throw new ReferralBillingError(422, "أكّد استلام المبلغ النقدي من المريض");
    return;
  }
  const order = r.orderId
    ? await prisma.order.findUnique({ where: { id: r.orderId }, select: { totalAmount: true, paymentStatus: true, status: true } })
    : null;
  if (!order || order.status === "CANCELLED") return;
  if (!order.totalAmount || order.totalAmount.lessThanOrEqualTo(0)) {
    throw new ReferralBillingError(422, "طلب الإحالة غير مسعّر — اتصل بمركز الاتصال قبل إرسال النتيجة");
  }
  if (order.paymentStatus !== "PAID" && !cashReceived) {
    throw new ReferralBillingError(422, "أكّد استلام المبلغ النقدي من المريض");
  }
}

/**
 * The referral finished — the centre's «مكتمل» (#38). Completes the order,
 * records the cash and the centre's debt for it, then settles: the centre is
 * credited its share, the referring doctor theirs.
 */
export async function completeReferralOrder(referralId: string, actorUserId: string) {
  const r = await load(prisma, referralId);
  if (!r || !billable(r) || !r.orderId) return { settled: false, settlementError: null as string | null };
  const orderId = r.orderId;
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { status: true, totalAmount: true, paymentStatus: true, orderNumber: true },
  });
  if (!order || order.status === "COMPLETED" || order.status === "CANCELLED" || !order.totalAmount) {
    return { settled: false, settlementError: null };
  }
  const cash = order.paymentStatus !== "PAID";
  const now = new Date();
  const completed = TIMELINE_STEPS.find((s) => s.code === "COMPLETED")!;

  await prisma.$transaction(async (tx) => {
    const n = await tx.order.updateMany({
      where: { id: orderId, status: order.status, paymentStatus: order.paymentStatus },
      data: {
        status: "COMPLETED",
        ...(cash
          ? { paymentStatus: "PAID", paymentMethod: "CASH", cashCollectedById: actorUserId, cashCollectedAt: now }
          : {}),
      },
    });
    if (n.count === 0) throw new ReferralBillingError(409, "تغيّر طلب الإحالة للتو — حدّث الصفحة");
    await tx.orderTimeline.upsert({
      where: { orderId_step: { orderId, step: completed.step } },
      create: { orderId, step: completed.step, title: completed.title, completedAt: now, completedBy: actorUserId },
      update: { completedAt: now, completedBy: actorUserId },
    });
    if (cash) {
      await tx.debt.create({
        data: {
          partnerId: r.toPartnerId,
          orderId,
          amount: order.totalAmount!,
          reason: `تحصيل نقدي — إحالة، طلب #${order.orderNumber.slice(-8)}`,
          dueDate: new Date(now.getTime() + CASH_DUE_DAYS * 24 * 60 * 60 * 1000),
        },
      });
    }
  }, TX_OPTIONS);

  try {
    await settleOrder(orderId, actorUserId);
    return { settled: true, settlementError: null };
  } catch (error) {
    return { settled: false, settlementError: error instanceof Error ? error.message : "فشل في التسوية" };
  }
}

/**
 * «استلمت» undone, within its window: the order it opened goes too — while
 * nothing has happened on it. Inside the caller's transaction.
 */
export async function withdrawReferralOrder(tx: Prisma.TransactionClient, referralId: string) {
  const r = await load(tx, referralId);
  if (!r?.orderId) return;
  const n = await tx.order.updateMany({
    where: { id: r.orderId, status: "ASSIGNED", paymentStatus: { not: "PAID" } },
    data: { status: "CANCELLED" },
  });
  if (n.count === 0) return; // already worked on — leave it for operations
  await tx.complexReferral.update({ where: { id: r.id }, data: { orderId: null } });
}
