import type { Prisma, ServiceType } from "@prisma/client";
import { prisma, TX_OPTIONS } from "@/lib/prisma";
import { OFFER_SERVICES_BY_ROLE } from "@/lib/offer-services";
import { CASH_DUE_DAYS, TIMELINE_STEPS, priceOrder } from "@/server/services/orders";
import { settleOrder } from "@/server/services/commission";
import { quoteService } from "@/server/services/pricing";
import { formatCurrency } from "@/lib/format";
import { withdrawable } from "@/server/services/request-orders";
import { isBilledRecipient } from "@/server/services/referral-rules";
import { orderChanged } from "./patient-notices";

/**
 * #28 — «نحتاج تفعيل نسبة داخلية (مثال: طبيب أحال مريضاً إلى مختبر أو أشعة نفس
 * المجمع)». A referral inside a complex never became an order, so the lab's
 * work on a referred patient was never billed and the referring doctor's share
 * had nothing to be paid from.
 *
 * Now, for a lab, a radiology centre or a pharmacy:
 *   - «استلمت» opens an order for that section, carrying the referring doctor as
 *     `referringPartnerId`, priced like any order;
 *   - finishing the referral (the result sent) is the centre's «مكتمل»: it
 *     confirms the patient's cash (#38), the order completes as PAID with the
 *     whole amount a Debt on the centre, and settlement pays the referrer the
 *     complex's rate out of the centre's share;
 *   - undoing «استلمت» within its window cancels the order it opened.
 *
 * The pharmacy joined on the owner's answer of 2026-12-21 — «نسبة الطبيب من
 * المختبر -الاشعة-الصيدلية والخ ضمن المجمع الواحد وتبقى حصة التطبيق كما هي» — and
 * its share is reckoned on the platform's dispensing price (صرف وصفات), not on
 * what the medicines cost, which the app does not record.
 *
 * A doctor receiving a referral is not billed: the patient books and pays for
 * that consultation as an appointment.
 */

const SLOT = {
  LAB: "assignedLabId",
  RADIOLOGY: "assignedRadiologyId",
  PHARMACY: "assignedPharmacyId",
} as const;

/**
 * The service billed when the referral does not name one of the section's own —
 * a «إحالة إلى طبيب» form sent to a pharmacy says IN_PERSON_CONSULT, which no
 * pharmacy sells and no contract of theirs could settle.
 */
const DEFAULT_SERVICE = { LAB: "LAB_TEST", RADIOLOGY: "RADIOLOGY", PHARMACY: "PHARMACY_DISPENSE" } as const;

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
  status: string;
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
      status: true,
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

const billable = (r: Billable) => isBilledRecipient(r.toPartner.type);

/** What the referral's order bills: the service it names, if this section sells it. */
function billedService(r: Billable): ServiceType {
  const section = r.toPartner.type as keyof typeof SLOT;
  const asked = r.serviceType as ServiceType | null;
  return asked && OFFER_SERVICES_BY_ROLE[section].includes(asked) ? asked : DEFAULT_SERVICE[section];
}

/** Would its order cost nothing? Asked before the order exists. */
async function freeForPatient(r: Billable): Promise<boolean> {
  try {
    const { totalAmount } = await quoteService({
      serviceType: billedService(r),
      source: "COMPLEX",
      partnerId: r.toPartnerId,
      userId: r.patientId,
    });
    return totalAmount.lessThanOrEqualTo(0);
  } catch {
    // No price to know: the confirmation is asked for, as for any amount.
    return false;
  }
}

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
  const section = r.toPartner.type as keyof typeof SLOT;
  const steps = TIMELINE_STEPS.filter((s) => s.step <= 3);
  const order = await tx.order.create({
    data: {
      patientId: r.patientId,
      patientName: r.patientName,
      patientPhone: r.patientPhone,
      serviceType: billedService(r),
      status: "ASSIGNED",
      // A referral inside a complex — priced at the complex's prices.
      source: "COMPLEX",
      notes: r.title ? `إحالة: ${r.title}` : "إحالة داخل المجمع",
      [SLOT[section]]: r.toPartnerId,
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

/**
 * Price the order a referral opened — after its transaction commits — and tell
 * the patient, amount included. They booked nothing: a priced order appeared in
 * their list with no word of where it came from. Best effort.
 */
export async function priceReferralOrder(orderId: string | null): Promise<string | null> {
  if (!orderId) return null;
  let amount: string | null = null;
  let failed: string | null = null;
  try {
    amount = formatCurrency(Number((await priceOrder({ orderId })).quote.totalAmount));
  } catch (error) {
    // Left unpriced, it is visible to operations, who can price it; the
    // referral itself is never blocked by a missing price.
    failed = error instanceof Error ? error.message : "تعذّر تسعير طلب الإحالة";
  }
  await announceReferralOrder(orderId, amount);
  return failed;
}

/** Said once: the section's next press prices an order still without a price. */
async function announceReferralOrder(orderId: string, amount: string | null) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { patientId: true, orderNumber: true, status: true, referringPartner: { select: { name: true } } },
  });
  if (!order || order.status === "CANCELLED") return;
  const detail = `بإحالة من ${order.referringPartner?.name ?? "طبيبك"} — ${amount ? `المبلغ ${amount}` : "لم يُحدَّد السعر بعد"}`;
  const told = await prisma.notification.findFirst({
    where: { userId: order.patientId, type: "order_update", body: { endsWith: `#${order.orderNumber.slice(-8)} — ${detail}` } },
    select: { id: true },
  });
  if (!told) await orderChanged(orderId, "PLACED", detail);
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
    // Already received with no order: it was taken up before its section was
    // billed for referrals. Nothing is owed on it, so nothing to confirm.
    if (r.status !== "sent") return;
    if (!cashReceived && !(await freeForPatient(r))) {
      throw new ReferralBillingError(422, "أكّد استلام المبلغ النقدي من المريض");
    }
    return;
  }
  const order = r.orderId
    ? await prisma.order.findUnique({ where: { id: r.orderId }, select: { totalAmount: true, paymentStatus: true, status: true } })
    : null;
  if (!order || order.status === "CANCELLED") return;
  if (order.status === "DELAYED") {
    throw new ReferralBillingError(409, "طلب الإحالة معلّق من مركز الاتصال — انتظر استئنافه");
  }
  if (order.totalAmount === null) {
    throw new ReferralBillingError(422, "طلب الإحالة غير مسعّر — اتصل بمركز الاتصال قبل إرسال النتيجة");
  }
  // Brought to 0 by a discount, there is nothing to collect.
  if (order.totalAmount.greaterThan(0) && order.paymentStatus !== "PAID" && !cashReceived) {
    throw new ReferralBillingError(422, "أكّد استلام المبلغ النقدي من المريض");
  }
}

/**
 * The referral finished — the centre's «مكتمل» (#38). Completes the order,
 * records the cash and the centre's debt for it, then settles: the centre is
 * credited its share, the referring doctor theirs. An order that costs nothing is
 * completed as paid, with no debt and nothing to settle.
 */
export async function completeReferralOrder(referralId: string, actorUserId: string) {
  const r = await load(prisma, referralId);
  if (!r || !billable(r) || !r.orderId) return { settled: false, settlementError: null as string | null };
  const orderId = r.orderId;
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { status: true, totalAmount: true, paymentStatus: true, orderNumber: true },
  });
  if (!order || ["COMPLETED", "CANCELLED", "DELAYED"].includes(order.status) || order.totalAmount === null) {
    return { settled: false, settlementError: null };
  }
  const free = order.totalAmount.lessThanOrEqualTo(0);
  const cash = order.paymentStatus !== "PAID" && !free;
  const now = new Date();
  const completed = TIMELINE_STEPS.find((s) => s.code === "COMPLETED")!;

  await prisma.$transaction(async (tx) => {
    const n = await tx.order.updateMany({
      where: { id: orderId, status: order.status, paymentStatus: order.paymentStatus },
      data: {
        status: "COMPLETED",
        ...(free ? { paymentStatus: "PAID" } : {}),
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

  await orderChanged(orderId, "COMPLETED");
  if (free) return { settled: true, settlementError: null };

  try {
    await settleOrder(orderId, actorUserId);
    return { settled: true, settlementError: null };
  } catch (error) {
    return { settled: false, settlementError: error instanceof Error ? error.message : "فشل في التسوية" };
  }
}

/**
 * The order a referral opened goes back with it. Two callers, one rule:
 *
 *  - the recipient undoing «استلمت» within its window;
 *  - the SENDER withdrawing the referral («سُحبت»), which used to leave the
 *    order behind — referral `cancelled`, order still ASSIGNED and priced, with
 *    no document behind it. The section would have worked it and the patient
 *    would have been charged for a request its doctor had taken back.
 *
 * Inside the caller's transaction. Returns why not, so a caller that must not
 * create an orphan can refuse instead; the undo path ignores it and leaves a
 * started order to operations, as it always did.
 */
export async function withdrawReferralOrder(
  tx: Prisma.TransactionClient,
  referralId: string
): Promise<{ ok: true; orderId: string | null } | { ok: false; reason: string }> {
  const r = await load(tx, referralId);
  if (!r?.orderId) return { ok: true, orderId: null };
  const order = await tx.order.findUnique({
    where: { id: r.orderId },
    select: { orderNumber: true, status: true, paymentStatus: true },
  });
  // The call centre or the patient cancelled it already: there is nothing left
  // to take back. It read as «started or paid», so the sender was sent to the
  // call centre to cancel an order the call centre had cancelled.
  if (!order || order.status === "CANCELLED") return { ok: true, orderId: null };
  const n = withdrawable(order)
    ? await tx.order.updateMany({
        where: { id: r.orderId, status: order.status, paymentStatus: order.paymentStatus },
        data: { status: "CANCELLED" },
      })
    : { count: 0 };
  if (n.count === 0) {
    // Already worked on or paid: cancelling it here would move money and undo
    // work this document no longer speaks for.
    return {
      ok: false,
      reason: `بدأ تنفيذ الطلب #${order.orderNumber.slice(-8)} أو دُفع — تواصل مع مركز الاتصال لإلغائه`,
    };
  }
  await tx.complexReferral.update({ where: { id: r.id }, data: { orderId: null } });
  return { ok: true, orderId: r.orderId };
}
