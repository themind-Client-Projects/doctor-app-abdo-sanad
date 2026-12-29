import { Prisma, type OrderSource, type OrderStatus, type ServiceType } from "@prisma/client";
import { prisma, TX_OPTIONS } from "@/lib/prisma";
import { formatCurrency } from "@/lib/format";
import { ORDER_STATUS_LABELS } from "@/lib/labels";
import { TIMELINE_STEPS, hasProvider, ladderOf, type LadderOrder, type TimelineStepCode } from "@/lib/order-ladder";
import { quoteService, redeemCoupon } from "./pricing";
import { settleOrder } from "./commission";
import { notifyPartner } from "./partner-wallet";
import { logAction } from "./audit";
import { notifyPatient, orderChanged, type OrderEvent } from "./patient-notices";
import { PROVIDER_SLOTS_IN_PRECEDENCE } from "@/lib/order-slots";

/**
 * Order lifecycle — "متابعة التنفيذ" (req L384-407).
 *
 * The requirement specifies an 11-step timeline. Only 3 steps had a writer, no
 * endpoint ever reached COMPLETED, and `PATCH /api/orders/[id]` could set any
 * status directly — so the ladder was decorative and an order could jump from
 * NEW to COMPLETED without passing through assignment or execution.
 *
 * That also meant settlement could never fire, because the commission engine
 * refuses to settle an order that is not COMPLETED.
 */

const D = Prisma.Decimal;

export { TIMELINE_STEPS };
export type { TimelineStepCode };

/**
 * The steps a PROVIDER records about their own work on an order.
 *
 * Contacting the patient, travelling, arriving, starting, finishing, and
 * uploading results are reports of work the nurse, driver or lab did — so they
 * are theirs to record. The others are decisions about the order: accepting and
 * assigning it (dispatch), telling the patient it is done, and completing it
 * (which settles the money). Those stay with operations.
 */
/**
 * The nurse's and driver's ladder — owner's answer #37, word for word:
 * «مقبول ← في الطريق ← وصلت ← قيد التنفيذ ← مكتمل». «مقبول» is the provider's
 * own «موافق» (#33), recorded in `IncomingWork`, not on the order's timeline;
 * «مكتمل» is `completeByProvider` in `field-work.ts`, which confirms the cash.
 */
export const FIELD_STEPS = ["IN_TRANSIT", "ARRIVED", "STARTED"] as const satisfies readonly TimelineStepCode[];

/**
 * Steps a nurse or driver never takes: «تم التواصل», and the result and notice
 * steps that belong to a lab's work. Never stamped on their behalf.
 */
export const FIELD_PASS_OVER: readonly number[] = [4, 8, 9, 10];

export const PROVIDER_STEPS = [
  "CONTACTED",
  "IN_TRANSIT",
  "ARRIVED",
  "STARTED",
  "SERVICE_DONE",
  "RESULTS_UPLOADED",
] as const satisfies readonly TimelineStepCode[];

const STEP_BY_CODE = new Map(TIMELINE_STEPS.map((s) => [s.code, s]));

/**
 * Legal status transitions.
 *
 * Anything not listed is rejected, so an order cannot skip execution or be
 * revived after cancellation.
 */
const TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  NEW: ["ACCEPTED", "CANCELLED", "DELAYED"],
  ACCEPTED: ["ASSIGNED", "CANCELLED", "DELAYED"],
  ASSIGNED: ["IN_TRANSIT", "IN_PROGRESS", "CANCELLED", "DELAYED"],
  IN_TRANSIT: ["ARRIVED", "CANCELLED", "DELAYED"],
  ARRIVED: ["IN_PROGRESS", "CANCELLED", "DELAYED"],
  IN_PROGRESS: ["COMPLETED", "CANCELLED", "DELAYED"],
  // On hold nothing moves: «استئناف» puts it back where it stood. Any step used
  // to lift the hold silently — the nurse pressed «في الطريق» on a held order.
  DELAYED: ["CANCELLED"],
  COMPLETED: [], // terminal
  CANCELLED: [], // terminal
};

export class OrderError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND"
      | "INVALID_TRANSITION"
      | "STEP_ALREADY_DONE"
      | "OUT_OF_ORDER"
      | "NO_PROVIDER"
      | "NOT_PRICED"
      | "CASH_UNCONFIRMED"
      | "ALREADY_SETTLED"
      /** The request is understood and the rules do not allow it. */
      | "RULE"
      /** Allowed, once the employee says they mean it. */
      | "CONFIRM_NEEDED"
      | "FORBIDDEN",
    message: string
  ) {
    super(message);
    this.name = "OrderError";
  }
}

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return from === to || TRANSITIONS[from].includes(to);
}

/**
 * Record a timeline step and move the order's status with it.
 *
 * Steps must be completed in order — marking "تم الوصول" before "في الطريق"
 * produces a timeline that reads plausibly but describes something that never
 * happened.
 */
export async function advanceOrder(params: {
  orderId: string;
  stepCode: TimelineStepCode;
  actorId?: string;
  description?: string;
  /**
   * Earlier steps this caller may leave unrecorded. Only the nurse/driver path
   * passes it (`FIELD_PASS_OVER`): their ladder is the owner's five stages
   * (#37), which have no «تم التواصل» and none of the lab's result steps. A
   * passed-over step is left EMPTY, never stamped — the timeline still says
   * only what happened.
   */
  mayPassOver?: readonly number[];
  /** Written in the same transaction as the step, or not at all. */
  alongside?: (tx: Prisma.TransactionClient) => Promise<void>;
}) {
  const target = STEP_BY_CODE.get(params.stepCode);
  if (!target) throw new OrderError("NOT_FOUND", "خطوة غير معروفة");

  const order = await prisma.order.findUnique({ where: { id: params.orderId }, select: LADDER_SELECT });
  if (!order) throw new OrderError("NOT_FOUND", "الطلب غير موجود");

  const ladder = ladderOf(toLadder(order));
  if (order.timeline.some((t) => t.step === target.step) && ladder.done.has(target.step)) {
    throw new OrderError("STEP_ALREADY_DONE", "تم تسجيل هذه الخطوة مسبقاً");
  }
  if (order.status === "DELAYED") {
    throw new OrderError("INVALID_TRANSITION", "الطلب معلّق — استأنفه أولاً");
  }
  // «تم تعيين منفذ الخدمة» with nobody assigned told the patient a provider was
  // on the way who did not exist.
  if (target.step >= 3 && !hasProvider(toLadder(order))) {
    throw new OrderError("NO_PROVIDER", "لا يوجد منفّذ معيّن على الطلب — عيّنه من مركز توزيع المهام");
  }
  if (target.step <= ladder.reached) {
    throw new OrderError("INVALID_TRANSITION", `تجاوز الطلب خطوة «${target.title}»`);
  }

  // Every earlier step this kind of order has must already be recorded. A gap
  // BEHIND the rung it stands on is not missing: it was passed over by whoever
  // took it there.
  const skippable = new Set([...(params.mayPassOver ?? []), ...ladder.skipped]);
  const missing = TIMELINE_STEPS.filter(
    (s) => s.step < target.step && s.step > ladder.reached && !skippable.has(s.step)
  );
  if (missing.length > 0) {
    throw new OrderError(
      "OUT_OF_ORDER",
      `يجب إكمال الخطوات السابقة أولاً: ${missing.map((m) => m.title).join("، ")}`
    );
  }

  const nextStatus = target.status as OrderStatus;
  // A visit that ended is finished whatever rung the call centre reached — even
  // one it never accepted.
  const visitClosed =
    nextStatus === "COMPLETED" &&
    order.appointment?.status === "completed" &&
    ["NEW", "ACCEPTED", "ASSIGNED", "IN_TRANSIT", "ARRIVED"].includes(order.status);
  if (!canTransition(order.status, nextStatus) && !visitClosed) {
    throw new OrderError(
      "INVALID_TRANSITION",
      `لا يمكن الانتقال من «${ORDER_STATUS_LABELS[order.status]}» إلى «${ORDER_STATUS_LABELS[nextStatus]}»`
    );
  }

  const moved = await prisma.$transaction(async (tx) => {
    // Claimed on the status it was decided against: a hold or a cancellation
    // landing in between must not be overwritten by this step.
    const n = await tx.order.updateMany({
      where: { id: order.id, status: order.status },
      data: { status: nextStatus },
    });
    if (n.count === 0) throw new OrderError("INVALID_TRANSITION", RACED);
    // `ASSIGNED` may find the row of a provider who has since refused; any other
    // row already there means someone recorded this very step first.
    if (target.step === 3) {
      await stampStep(tx, order.id, 3, params.actorId ?? null, params.description ?? null);
    } else {
      await tx.orderTimeline.create({
        data: {
          orderId: order.id,
          step: target.step,
          title: target.title,
          description: params.description ?? null,
          completedAt: new Date(),
          completedBy: params.actorId ?? null,
        },
      });
    }
    const row = await tx.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { timeline: { orderBy: { step: "asc" } } },
    });
    await params.alongside?.(tx);
    return row;
  }, TX_OPTIONS);
  const event = PATIENT_EVENT[params.stepCode];
  if (event) await orderChanged(order.id, event);
  if (params.stepCode === "PATIENT_NOTIFIED") await tellServiceDone(moved, ladder.done.has(9));
  return moved;
}

/**
 * «تم إشعار المريض» — the step used to be stamped and nobody was told. A result
 * already announced by its section is not announced twice.
 */
async function tellServiceDone(order: { patientId: string; orderNumber: string; createdAt: Date }, withResult: boolean) {
  const ref = `#${order.orderNumber.slice(-8)}`;
  try {
    const told = await prisma.notification.findFirst({
      where: { userId: order.patientId, type: "result_ready", body: { contains: ref }, createdAt: { gte: order.createdAt } },
      select: { id: true },
    });
    if (told) return;
    await notifyPatient(
      order.patientId,
      withResult
        ? { title: "نتائجك جاهزة", body: `طلب ${ref} — تجدها في «نتائجي»`, type: "result_ready" }
        : { title: "انتهت الخدمة المطلوبة", body: `طلب ${ref}`, type: "order_update" }
    );
  } catch (error) {
    // The step is recorded either way; an unsent notice must not undo it.
    console.error("[orders] service-done notice", error instanceof Error ? error.message : error);
  }
}

export const RACED = "تغيّرت حالة الطلب للتو — حدّث الصفحة";

/** What `ladderOf` needs of an order. */
export const LADDER_SELECT = {
  id: true,
  status: true,
  serviceType: true,
  assignedDoctorId: true,
  assignedLabId: true,
  assignedPharmacyId: true,
  assignedRadiologyId: true,
  assignedNurseId: true,
  assignedDriverId: true,
  timeline: { select: { step: true } },
  appointment: { select: { status: true } },
  labSamples: { where: { deletedAt: null }, select: { status: true } },
  radiologyRequests: { where: { deletedAt: null }, select: { status: true } },
} satisfies Prisma.OrderSelect;

type LadderRow = Omit<LadderOrder, "visitCompleted" | "hasResult"> & {
  appointment: { status: string } | null;
  labSamples: { status: string }[];
  radiologyRequests: { status: string }[];
};

/** A result exists once its section says it is ready; before that there is a sample, not a result. */
const RESULT_READY = ["ready", "sent_to_doctor", "sent_to_patient", "report_ready", "images_attached"];

export const toLadder = (o: LadderRow): LadderOrder => ({
  ...o,
  visitCompleted: o.appointment?.status === "completed",
  hasResult: [...o.labSamples, ...o.radiologyRequests].some((r) => RESULT_READY.includes(r.status)),
});

/** An unpaid order with more than one provider: who has the cash must be said. */
export async function cashHolderUnclear(orderId: string): Promise<boolean> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { ...LADDER_SELECT, paymentStatus: true, totalAmount: true },
  });
  if (!order || order.paymentStatus === "PAID" || order.status === "COMPLETED" || !order.totalAmount?.greaterThan(0)) return false;
  return new Set(PROVIDER_SLOTS_IN_PRECEDENCE.map((slot) => order[slot]).filter(Boolean)).size > 1;
}

/** Should this order end in a result, and has none? */
export async function resultMissing(orderId: string): Promise<boolean> {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: LADDER_SELECT });
  return order !== null && order.status !== "COMPLETED" && ladderOf(toLadder(order)).resultMissing;
}

/** Record a rung, replacing what an earlier provider or decision left on it. */
export async function stampStep(
  tx: Prisma.TransactionClient,
  orderId: string,
  step: number,
  actorId: string | null,
  description: string | null = null
) {
  const { title } = TIMELINE_STEPS.find((s) => s.step === step)!;
  const data = { title, description, completedAt: new Date(), completedBy: actorId };
  await tx.orderTimeline.upsert({
    where: { orderId_step: { orderId, step } },
    create: { orderId, step, ...data },
    update: data,
  });
}

/** The steps a patient is told about; the rest are the provider's own record. */
const PATIENT_EVENT: Partial<Record<TimelineStepCode, OrderEvent>> = {
  ACCEPTED: "ACCEPTED",
  ASSIGNED: "ASSIGNED",
  IN_TRANSIT: "IN_TRANSIT",
  ARRIVED: "ARRIVED",
  STARTED: "STARTED",
  COMPLETED: "COMPLETED",
};

/**
 * Price an order and store the amount.
 *
 * `Order.totalAmount` was added in Step 3 but nothing ever populated it, so
 * every order reached settlement with nothing to split.
 */
export async function priceOrder(params: {
  orderId: string;
  couponCode?: string | null;
}) {
  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    select: {
      id: true,
      status: true,
      serviceType: true,
      source: true,
      patientId: true,
      assignedDoctorId: true,
      assignedLabId: true,
      assignedPharmacyId: true,
      assignedRadiologyId: true,
      assignedNurseId: true,
      assignedDriverId: true,
      orderSettlement: { select: { id: true, status: true } },
      paymentStatus: true,
      totalAmount: true,
      tripType: true,
      companionServices: true,
      deletedAt: true,
    },
  });
  if (!order || order.deletedAt) throw new OrderError("NOT_FOUND", "الطلب غير موجود");

  // Re-pricing a settled order left OrderSettlement.totalAmount and
  // Order.totalAmount permanently disagreeing — the ledger that moved the
  // money and the figure the finance screen reads, with nothing flagging it.
  if (order.orderSettlement && order.orderSettlement.status !== "REVERSED") {
    throw new OrderError("ALREADY_SETTLED", "لا يمكن تسعير طلب تمت تسويته");
  }
  // A price already agreed does not move once work starts. A FIRST price may be
  // set until the end: an order that started unpriced could otherwise never be
  // priced, and so never completed by anyone.
  const first = order.totalAmount === null && order.status !== "COMPLETED" && order.status !== "CANCELLED";
  if (!first && !REPRICEABLE_STATUSES.has(order.status)) {
    throw new OrderError("INVALID_TRANSITION", "لا يمكن تغيير سعر الطلب بعد بدء التنفيذ");
  }

  // Money already taken fixes the price. Re-pricing a wallet-paid order moved
  // `totalAmount` away from what was debited: the settlement then split a
  // figure nobody paid, and a cancel refunded the new figure — more, or less,
  // than the patient gave. Cancel (which refunds) and book again instead.
  if (order.paymentStatus === "PAID" && order.totalAmount !== null) {
    throw new OrderError("INVALID_TRANSITION", "لا يمكن إعادة تسعير طلب مدفوع — ألغِه ليُسترجع المبلغ ثم أنشئ طلباً جديداً");
  }

  const providerId = payerOf(order);

  // The contract floor is looked up from the provider, so pricing before
  // assignment silently skipped it — a coupon could then cut below what the
  // partner's contract guarantees, and assignment afterwards never re-checked.
  if (!providerId) {
    throw new OrderError("NO_PROVIDER", "يجب تعيين مقدم الخدمة قبل التسعير");
  }

  const quote = await quoteOrder(order, providerId, params.couponCode ?? null);

  // One transaction: the order's price and the coupon's consumption must not
  // be able to disagree. Previously the update committed first, so a failure
  // in between left the discount applied and the coupon unconsumed — reusable
  // indefinitely.
  const updated = await prisma.$transaction(async (tx) => {
    // Re-pricing with a different coupon used to orphan the first redemption:
    // it stayed recorded against this order at an amount no longer applied,
    // burning the patient's one-per-user allowance for nothing.
    const stale = await tx.couponRedemption.findMany({ where: { orderId: order.id } });
    for (const r of stale) {
      await tx.couponRedemption.delete({ where: { id: r.id } });
      await tx.coupon.update({
        where: { id: r.couponId },
        data: { usedCount: { decrement: 1 } },
      });
    }

    // Claimed on what was quoted: another provider, a payment or a change of
    // status since then would make this the price of a different order.
    const claimed = await tx.order.updateMany({
      where: {
        id: order.id,
        status: order.status,
        paymentStatus: order.paymentStatus,
        ...Object.fromEntries(PROVIDER_SLOTS_IN_PRECEDENCE.map((slot) => [slot, order[slot]])),
      },
      data: {
        subtotal: quote.subtotal,
        discountTotal: quote.discountTotal,
        totalAmount: quote.totalAmount,
        currency: quote.currency,
      },
    });
    if (claimed.count === 0) throw new OrderError("INVALID_TRANSITION", RACED);
    // The visit prints the same fee its order charges.
    await tx.appointment.updateMany({
      where: { orderId: order.id, status: "scheduled" },
      data: { price: quote.totalAmount },
    });
    const row = await tx.order.findUniqueOrThrow({ where: { id: order.id } });

    if (quote.appliedCoupon && order.patientId) {
      await redeemCoupon(
        {
          couponId: quote.appliedCoupon.id,
          userId: order.patientId,
          orderId: order.id,
          // The coupon's OWN contribution, not the total discount — otherwise
          // a standing service discount inflated every coupon-ROI figure.
          amount: quote.couponDiscount,
          maxUses: quote.appliedCoupon.maxUses,
        },
        tx
      );
    }

    return row;
  }, TX_OPTIONS);

  return { order: updated, quote };
}

type Slots = Record<(typeof PROVIDER_SLOTS_IN_PRECEDENCE)[number], string | null>;

/**
 * The provider an order is priced by and paid to. The same precedence as
 * `settleOrder`: the two must agree, or a consultation would price against one
 * contract and pay another.
 */
export function payerOf(order: Slots): string | null {
  return PROVIDER_SLOTS_IN_PRECEDENCE.map((slot) => order[slot]).find(Boolean) ?? null;
}

/** What this order would cost with this provider. Writes nothing. */
export async function quoteOrder(
  order: {
    id: string;
    serviceType: ServiceType;
    source: OrderSource;
    patientId: string;
    tripType: string | null;
    companionServices: string | null;
  },
  providerId: string,
  couponCode: string | null
) {
  const service = await quoteService({
    serviceType: order.serviceType,
    source: order.source,
    tripType: order.tripType,
    couponCode,
    partnerId: providerId,
    userId: order.patientId,
    // Its own earlier redemption of the same coupon is replaced, not a second
    // use: without this, re-pricing with the order's own coupon always failed
    // «لقد استخدمت هذا الكوبون مسبقاً».
    orderId: order.id,
  });
  // The nurse companion on a taxi, at the price the admin set — a second
  // service on the same order, so no discount touches it. Part of pricing
  // rather than added after it, or re-pricing the order would drop it.
  const addon = await taxiCompanionFee(order);
  return { ...service, subtotal: service.subtotal.plus(addon), totalAmount: service.totalAmount.plus(addon) };
}

/** The coupon an order already carries, to price it again with. */
export async function couponOf(orderId: string): Promise<string | null> {
  const row = await prisma.couponRedemption.findFirst({ where: { orderId }, select: { coupon: { select: { code: true } } } });
  return row?.coupon.code ?? null;
}

/** `taxi.nursing_addon` for a taxi with a nurse aboard; zero otherwise. */
async function taxiCompanionFee(order: { serviceType: string; companionServices: string | null }) {
  if (order.serviceType !== "TAXI" || !order.companionServices?.trim()) return new D(0);
  const flag = await prisma.featureFlag.findUnique({
    where: { key: "taxi.nursing_addon" },
    select: { isEnabled: true, numericValue: true },
  });
  return flag?.isEnabled && flag.numericValue?.greaterThan(0) ? flag.numericValue : new D(0);
}

/** What about a trip its price depends on: two trips or one, and a nurse aboard. */
const fareBasis = (t: { tripType: string | null; companionServices: string | null }) =>
  `${t.tripType === "ROUND_TRIP"}|${Boolean(t.companionServices?.trim())}`;

/**
 * Correct a trip's destination and kind, keeping its price true to it.
 *
 * The call centre edits a trip after it was priced (#40). Turning «ذهاب فقط» into
 * «ذهاب وعودة» makes it two trips, so the order is priced again — with the coupon
 * it already carries. When the money is taken or the driver has set out the
 * price can no longer move, so neither may what it was based on.
 */
export async function updateTrip(orderId: string, data: Prisma.OrderUncheckedUpdateInput) {
  const before = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      status: true,
      serviceType: true,
      paymentStatus: true,
      totalAmount: true,
      tripType: true,
      companionServices: true,
    },
  });
  if (!before) throw new OrderError("NOT_FOUND", "الطلب غير موجود");
  if (before.status === "COMPLETED" || before.status === "CANCELLED") {
    throw new OrderError("INVALID_TRANSITION", "انتهى هذا الطلب — لا يمكن تعديل بياناته");
  }

  const after = {
    tripType: data.tripType === undefined ? before.tripType : (data.tripType as string | null),
    companionServices:
      data.companionServices === undefined ? before.companionServices : (data.companionServices as string | null),
  };
  const reprice =
    before.serviceType === "TAXI" && before.totalAmount !== null && fareBasis(before) !== fareBasis(after);

  if (reprice && before.paymentStatus === "PAID") {
    throw new OrderError(
      "INVALID_TRANSITION",
      "الطلب مدفوع، وهذا التعديل يغيّر سعره — ألغِه ليُسترجع المبلغ ثم أنشئ طلباً جديداً"
    );
  }
  if (reprice && !REPRICEABLE_STATUSES.has(before.status)) {
    throw new OrderError("INVALID_TRANSITION", "بدأ تنفيذ الرحلة — لا يمكن تعديل ما يغيّر سعرها");
  }

  const updated = await prisma.order.update({ where: { id: orderId }, data });
  if (!reprice) return updated;
  try {
    const { order } = await priceOrder({ orderId, couponCode: await couponOf(orderId) });
    return order;
  } catch (error) {
    // Never leave a round trip at a one-way price: undo what could not be priced.
    await prisma.order.update({
      where: { id: orderId },
      data: { tripType: before.tripType, companionServices: before.companionServices },
    });
    throw error;
  }
}

/**
 * Give back the coupon a cancelled order used. The redemption stayed: the
 * patient's one use of the coupon, and a place under its cap, were spent on a
 * service that never happened. Idempotent — a second call finds nothing.
 */
export async function releaseCouponOnCancel(orderId: string) {
  await prisma.$transaction(async (tx) => {
    const rows = await tx.couponRedemption.findMany({ where: { orderId } });
    for (const r of rows) {
      const n = await tx.couponRedemption.deleteMany({ where: { id: r.id } });
      if (n.count === 0) continue;
      await tx.coupon.updateMany({
        where: { id: r.couponId, usedCount: { gt: 0 } },
        data: { usedCount: { decrement: 1 } },
      });
    }
  }, TX_OPTIONS);
}

/** Pricing is only meaningful before execution starts. */
const REPRICEABLE_STATUSES = new Set<OrderStatus>([
  "NEW",
  "ACCEPTED",
  "ASSIGNED",
  "DELAYED",
]);

/**
 * How long a provider has to hand over cash collected from a patient (#38).
 * After that the debt reads «متأخر» on the admin's wallets screen.
 */
export const CASH_DUE_DAYS = 7;

/**
 * Complete an order and settle it.
 *
 * This is the only path to COMPLETED, and therefore the only trigger for
 * revenue distribution.
 *
 * An order not paid in the app was paid in CASH to the provider who did the
 * work. Completing one from operations used to leave it UNPAID, which
 * settlement refuses — and the provider could no longer confirm the cash
 * either, the order being completed — so it could never be paid out and the
 * cash in the provider's hand was never recorded as owed. Operations now
 * confirms the collection (`cashReceived`), and completion records it exactly
 * as the provider's own «مكتمل» does (#38): the order PAID, the whole amount a
 * Debt on that provider, due in CASH_DUE_DAYS.
 *
 * An order a discount brought to 0 is priced: there is no cash to confirm, no
 * debt and nothing to distribute, so it is completed as PAID and that is all.
 *
 * An order already completed but never marked collected is finished here too —
 * «تسجيل التحصيل» on التسويات. Repeating the call used to answer «تم تسجيل هذه
 * الخطوة مسبقاً», so such an order could never be collected or paid out.
 */
export async function completeOrder(params: {
  orderId: string;
  actorId?: string;
  /** Operations' confirmation that the provider collected the cash. */
  cashReceived?: boolean;
  /** Which of the order's providers took it — a delivery has a pharmacy and a
   *  driver, and the debt belongs to the one with the money in hand. */
  cashHolderId?: string | null;
  /** Settlement is best-effort: a completed service must not be un-completed
   *  because a contract is missing. The failure is reported, not swallowed. */
  settle?: boolean;
}) {
  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    select: {
      id: true,
      status: true,
      totalAmount: true,
      paymentStatus: true,
      orderNumber: true,
      assignedDoctorId: true,
      assignedLabId: true,
      assignedPharmacyId: true,
      assignedRadiologyId: true,
      assignedNurseId: true,
      assignedDriverId: true,
      orderSettlement: { select: { status: true } },
      appointment: { select: { status: true } },
      timeline: { where: { step: { in: [2, 3] } }, select: { step: true } },
    },
  });
  if (!order) throw new OrderError("NOT_FOUND", "الطلب غير موجود");
  if (order.totalAmount === null) throw new OrderError("NOT_PRICED", "يجب تسعير الطلب قبل إكماله");
  const free = order.totalAmount.lessThanOrEqualTo(0);
  const cash = order.paymentStatus !== "PAID" && !free;
  // The provider who did the work holds the cash — the same precedence
  // settlement uses to decide who the provider is.
  if (cash && params.cashHolderId && !PROVIDER_SLOTS_IN_PRECEDENCE.some((slot) => order[slot] === params.cashHolderId)) {
    throw new OrderError("RULE", "من استلم المبلغ ليس من منفّذي هذا الطلب — حدّث الصفحة");
  }
  const collector = params.cashHolderId ?? payerOf(order);
  if (cash && params.cashReceived !== true) {
    throw new OrderError("CASH_UNCONFIRMED", "أكّد أن المنفّذ استلم المبلغ النقدي من المريض");
  }
  if (cash && !collector) throw new OrderError("NO_PROVIDER", "لا يوجد منفّذ معيّن ليُسجَّل عليه المبلغ النقدي");

  /** The cash recorded: the order paid, the whole amount owed by the provider. */
  const recordCash = async (tx: Prisma.TransactionClient) => {
    const now = new Date();
    // Guarded: only an order still unpaid becomes paid, once.
    const n = await tx.order.updateMany({
      where: { id: order.id, status: "COMPLETED", paymentStatus: { not: "PAID" } },
      data: {
        paymentStatus: "PAID",
        paymentMethod: "CASH",
        cashCollectedById: params.actorId ?? null,
        cashCollectedAt: now,
      },
    });
    if (n.count === 0) return;
    await tx.debt.create({
      data: {
        partnerId: collector!,
        orderId: order.id,
        amount: order.totalAmount!,
        reason: `تحصيل نقدي — طلب #${order.orderNumber.slice(-8)}`,
        dueDate: new Date(now.getTime() + CASH_DUE_DAYS * 24 * 60 * 60 * 1000),
      },
    });
    // Recorded for them by the call centre: they learn it now, not when it is late.
    const holder = await tx.partner.findUnique({ where: { id: collector! }, select: { userId: true } });
    if (holder && holder.userId !== params.actorId) {
      await notifyPartner(tx, holder.userId, {
        title: "سُجّل مبلغ نقدي بذمتك",
        body: `${formatCurrency(order.totalAmount!.toString())} — طلب #${order.orderNumber.slice(-8)}، يُسلَّم للتطبيق خلال ${CASH_DUE_DAYS} أيام`,
        type: "debt",
      });
    }
    if (params.actorId) {
      await logAction(
        {
          userId: params.actorId,
          action: "تسجيل تحصيل نقدي لطلب",
          entityType: "order",
          entityId: order.id,
          subject: order.orderNumber,
          details: { amount: order.totalAmount!.toString(), partnerId: collector },
        },
        tx
      );
    }
  };

  const uncollected = cash && order.status === "COMPLETED";
  if (uncollected && order.orderSettlement?.status === "SETTLED") {
    throw new OrderError("INVALID_TRANSITION", "وُزّعت حصص هذا الطلب مسبقاً");
  }
  // One transaction for the step and the cash: apart, a failure between them
  // left the order completed, unpaid and owed by nobody.
  const completed = uncollected
    ? await prisma.$transaction(async (tx) => {
        await recordCash(tx);
        return tx.order.findUniqueOrThrow({
          where: { id: order.id },
          include: { timeline: { orderBy: { step: "asc" } } },
        });
      }, TX_OPTIONS)
    : await advanceOrder({
        orderId: params.orderId,
        stepCode: "COMPLETED",
        actorId: params.actorId,
        alongside: async (tx) => {
          // The call was held before anyone pressed «قبول»: this one press is
          // the acceptance too, and the timeline says who made it.
          if (order.appointment?.status === "completed") {
            for (const step of [2, 3].filter((s) => !order.timeline.some((t) => t.step === s))) {
              await stampStep(tx, order.id, step, params.actorId ?? null, "سُجّلت عند إكمال الطلب بعد انتهاء الزيارة");
            }
          }
          if (params.actorId) {
            await tx.order.updateMany({
              where: { id: order.id, operationsEmployeeId: null },
              data: { operationsEmployeeId: params.actorId },
            });
          }
          if (cash) await recordCash(tx);
          // Only while it is still free: re-priced a moment ago, it stays uncollected.
          if (free) {
            await tx.order.updateMany({ where: { id: order.id, totalAmount: { lte: 0 } }, data: { paymentStatus: "PAID" } });
          }
        },
      });

  if (params.settle === false || free) return { order: completed, settlement: null, settlementError: null };

  try {
    const settlement = await settleOrder(params.orderId, params.actorId);
    return { order: completed, settlement, settlementError: null };
  } catch (error) {
    return {
      order: completed,
      settlement: null,
      settlementError: error instanceof Error ? error.message : "فشل في التسوية",
    };
  }
}

/**
 * The timeline as the tracking UI needs it: every step, done or pending, and
 * whether this kind of order has it at all (`applies`).
 */
export async function getTimeline(orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { ...LADDER_SELECT, timeline: { orderBy: { step: "asc" as const } } },
  });
  const rows = order?.timeline ?? [];
  const ladder = order ? ladderOf(toLadder(order)) : null;
  const byStep = new Map(rows.map((r) => [r.step, r]));

  return TIMELINE_STEPS.map((s) => {
    const row = ladder?.done.has(s.step) ? byStep.get(s.step) : undefined;
    return {
      step: s.step,
      code: s.code,
      title: s.title,
      completed: Boolean(row?.completedAt),
      completedAt: row?.completedAt ?? null,
      completedBy: row?.completedBy ?? null,
      description: row?.description ?? null,
      applies: Boolean(row) || !ladder?.skipped.has(s.step) || (s.step === 9 && Boolean(ladder?.resultMissing)),
    };
  });
}

/**
 * Record a step on a linked order, but never fail the caller if it cannot.
 *
 * A lab marking a result ready, or a centre attaching a report, is genuinely
 * the order's "تم رفع النتائج" — and nothing connected the two, so a patient
 * watching their tracking screen saw the order frozen at "بدأ التنفيذ" while
 * the result sat finished in the lab's queue.
 *
 * Best-effort on purpose. `advanceOrder` is strict: it refuses a step whose
 * predecessors are missing, and a walk-in sample attached to an order that
 * operations has not moved along yet is an ordinary, expected case. The
 * clinical record is the source of truth and must be saved either way — so the
 * outcome is REPORTED rather than thrown, and the screen can say "النتيجة
 * محفوظة، ولم يتقدّم الطلب" instead of pretending one of the two happened.
 */
export async function advanceOrderQuietly(params: {
  orderId: string | null;
  stepCode: TimelineStepCode;
  actorId?: string;
  description?: string;
  /** As on `advanceOrder`: steps this kind of work never has. */
  mayPassOver?: readonly number[];
}): Promise<{ advanced: boolean; reason: string | null }> {
  if (!params.orderId) return { advanced: false, reason: null };

  try {
    await advanceOrder({
      orderId: params.orderId,
      stepCode: params.stepCode,
      actorId: params.actorId,
      description: params.description,
      mayPassOver: params.mayPassOver,
    });
    return { advanced: true, reason: null };
  } catch (error) {
    // Already recorded is not a problem worth reporting: the order is where
    // this wanted to put it.
    if (error instanceof OrderError) {
      if (error.code === "STEP_ALREADY_DONE") return { advanced: true, reason: null };
      return { advanced: false, reason: error.message };
    }
    throw error;
  }
}
