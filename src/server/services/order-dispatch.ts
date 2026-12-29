import { Prisma, type OrderStatus, type ServiceType } from "@prisma/client";
import { prisma, TX_OPTIONS } from "@/lib/prisma";
import { formatCurrency } from "@/lib/format";
import { AT_HOME_SERVICES, hasProvider, statusAtStep } from "@/lib/order-ladder";
import { PROVIDER_SLOT, PROVIDER_SLOTS_IN_PRECEDENCE, type ProviderRole, type ProviderSlot } from "@/lib/order-slots";
import { ORDER_STATUS_LABELS, SERVICE_TYPE_LABELS } from "@/lib/labels";
import { SLOT_MINUTES, hoursOn, minutesOf, slotInstant, type WorkingHours } from "@/lib/doctor-slots";
import { baghdadDayKey } from "@/lib/time";
import { logAction } from "./audit";
import { SLOT_TAKEN, SlotError, assertBookable, lockDoctor, slotNote, slotTaken } from "./appointments";
import { noticeCreated, notifyPatient, orderChanged } from "./patient-notices";
import { refundOrderToWallet } from "./patient-wallet";
import { holdsDocuments, moveDocuments, returnDocuments } from "./request-orders";
import {
  OrderError,
  RACED,
  couponOf,
  payerOf,
  priceOrder,
  quoteOrder,
  releaseCouponOnCancel,
  stampStep,
  toLadder,
  LADDER_SELECT,
} from "./orders";

/**
 * What the call centre DECIDES about an order: accept, reject, hold, resume,
 * assign, hand over, cancel. The work itself — the 11 steps, the price, the
 * money — is `orders.ts`.
 *
 * Every decision goes through `withOrder`: the row is locked, read, checked and
 * written in one transaction. قبول, تعليق and التعيين used to write whatever
 * the order's state was, so a settled order could be held, then cancelled — the
 * patient refunded for a service its doctor had already been paid for — and an
 * order the patient had just cancelled came back to life under an old list.
 */

const SELECT = {
  ...LADDER_SELECT,
  orderNumber: true,
  patientId: true,
  patientName: true,
  source: true,
  governorateId: true,
  totalAmount: true,
  paymentStatus: true,
  tripType: true,
  companionServices: true,
  operationsEmployeeId: true,
  notes: true,
  orderSettlement: { select: { status: true } },
  appointment: { select: { id: true, status: true, doctorId: true, date: true, time: true, type: true } },
} satisfies Prisma.OrderSelect;

type Row = Prisma.OrderGetPayload<{ select: typeof SELECT }>;
type Tx = Prisma.TransactionClient;

const SETTLED = "وُزّعت حصص هذا الطلب — عكس التسوية أولاً";
const ref = (o: { orderNumber: string }) => `#${o.orderNumber.slice(-8)}`;

/** Lock the order, then decide. Nothing changes on an order already paid out. */
export async function withOrder<T>(orderId: string, decide: (tx: Tx, order: Row) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
    const order = await tx.order.findFirst({ where: { id: orderId, deletedAt: null }, select: SELECT });
    if (!order) throw new OrderError("NOT_FOUND", "الطلب غير موجود");
    if (order.orderSettlement?.status === "SETTLED") throw new OrderError("ALREADY_SETTLED", SETTLED);
    return decide(tx, order);
  }, TX_OPTIONS);
}

function allowed(order: Row, from: readonly OrderStatus[], sentence: string) {
  if (!from.includes(order.status)) {
    throw new OrderError("INVALID_TRANSITION", `${sentence} — حالته الآن «${ORDER_STATUS_LABELS[order.status]}»`);
  }
}

/** Whoever first handles an order owns it; acting on a colleague's does not take it. */
const ownedBy = (order: Row, actorId: string) => order.operationsEmployeeId ?? actorId;

/* ------------------------------- providers -------------------------------- */

const PROVIDER_SELECT = {
  id: true,
  type: true,
  name: true,
  status: true,
  deletedAt: true,
  userId: true,
  governorateId: true,
  governorate: { select: { name: true } },
  user: {
    select: {
      isActive: true,
      deletedAt: true,
      doctorProfile: {
        select: {
          id: true,
          schedules: { where: { isActive: true }, select: { dayOfWeek: true, startTime: true, endTime: true } },
        },
      },
    },
  },
  contract: { select: { isActive: true, services: true, governorates: true } },
  serviceConfigs: { select: { serviceType: true, status: true, governorates: true, workHours: true } },
} satisfies Prisma.PartnerSelect;
export { PROVIDER_SELECT };

export type ProviderRecord = Prisma.PartnerGetPayload<{ select: typeof PROVIDER_SELECT }>;

/** Why this provider cannot take any work at all, or null. */
export function unavailable(p: ProviderRecord): string | null {
  if (p.deletedAt) return "هذا الشريك مؤرشف";
  if (p.status !== "ACTIVE") return "هذا الشريك غير مفعّل حالياً";
  if (!p.user.isActive || p.user.deletedAt) return "حساب هذا الشريك موقوف — لن يصله الطلب";
  // A complex is a partner of type DOCTOR too; it sees no patients itself.
  if (p.type === "DOCTOR" && !p.user.doctorProfile) return "هذا مجمع وليس طبيباً";
  return null;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Which kind of provider performs each service. Beside them a nurse may draw
 *  the sample and a driver may carry it, so those two are never «wrong». */
const PERFORMED_BY: Record<ServiceType, readonly ProviderRole[]> = {
  IN_PERSON_CONSULT: ["DOCTOR"],
  ONLINE_CONSULT: ["DOCTOR"],
  HOME_VISIT: ["DOCTOR", "NURSE"],
  HOME_BLOOD_DRAW: ["LAB", "NURSE"],
  HOME_LAB_TEST: ["LAB"],
  LAB_TEST: ["LAB"],
  RADIOLOGY: ["RADIOLOGY"],
  PHARMACY_DISPENSE: ["PHARMACY"],
  MEDICINE_DELIVERY: ["PHARMACY", "DRIVER"],
  NURSING: ["NURSE"],
  PHYSIOTHERAPY: ["NURSE"],
  SURGERY: ["DOCTOR"],
  BLOOD_BANK: ["LAB"],
  TAXI: ["DRIVER"],
};

/**
 * What does not fit between this provider and this order. Reported, never a
 * refusal: the employee may know better, and says so by confirming.
 *
 * The admin's service switches decide; a provider with no switch for it falls
 * back to the services named in their contract.
 */
export function mismatchOf(
  p: ProviderRecord,
  order: {
    serviceType: ServiceType;
    governorate?: { name: string } | null;
    /** A visit already fixed: the new doctor takes it at the same time. */
    appointment?: { date: Date; time: string; status: string } | null;
  }
): string[] {
  const service = SERVICE_TYPE_LABELS[order.serviceType];
  const performs = PERFORMED_BY[order.serviceType].includes(p.type as ProviderRole);
  const config = p.serviceConfigs.find((c) => c.serviceType === order.serviceType);
  const offers = config
    ? config.status === "ACTIVE" || config.status === "REACTIVATED"
    : strings(p.contract?.isActive ? p.contract.services : []).includes(order.serviceType);
  const helper = !performs && (p.type === "DRIVER" || (p.type === "NURSE" && AT_HOME_SERVICES.includes(order.serviceType)));
  const wrongService = helper || (performs && offers) ? null : `لا يقدّم خدمة «${service}»`;

  // A call has no distance.
  const where = order.governorate?.name ?? null;
  let wrongPlace: string | null = null;
  if (where && order.serviceType !== "ONLINE_CONSULT") {
    const covered = strings(config?.governorates).length
      ? strings(config?.governorates)
      : strings(p.contract?.isActive ? p.contract.governorates : []);
    if (covered.length > 0) wrongPlace = covered.includes(where) ? null : `لا يغطي ${where}`;
    else if (p.governorate) wrongPlace = p.governorate.name === where ? null : `في ${p.governorate.name} والمريض في ${where}`;
  }

  const visit = order.appointment;
  const doctor = p.type === "DOCTOR" ? p.user.doctorProfile : null;
  const wrongTime =
    doctor && visit?.status === "scheduled" && !withinHours(doctor.schedules, visit)
      ? `لا يعمل وقت الموعد (${baghdadDayKey(visit.date)} ${visit.time})`
      : null;
  return [wrongService, wrongPlace, wrongTime].filter((x): x is string => Boolean(x));
}

function withinHours(schedules: readonly WorkingHours[], visit: { date: Date; time: string }) {
  const row = hoursOn(schedules, baghdadDayKey(visit.date));
  const [at, from, to] = [visit.time, row?.startTime ?? "", row?.endTime ?? ""].map(minutesOf);
  return at !== null && from !== null && to !== null && at >= from && at + SLOT_MINUTES <= to;
}

async function partnersOf(order: Pick<Row, ProviderSlot>) {
  const ids = PROVIDER_SLOTS_IN_PRECEDENCE.map((s) => order[s]).filter((id): id is string => Boolean(id));
  return ids.length ? prisma.partner.findMany({ where: { id: { in: ids } }, select: PROVIDER_SELECT }) : [];
}

/** A line in the provider's own feed. Never fails what it reports. */
export async function notifyProviders(userIds: string[], title: string, body: string) {
  for (const userId of new Set(userIds)) {
    try {
      const { id } = await prisma.notification.create({
        data: { userId, title, body, type: "order_update" },
        select: { id: true },
      });
      noticeCreated.listener?.(id);
    } catch (error) {
      console.error("[order-dispatch] notice", error instanceof Error ? error.message : error);
    }
  }
}

const describe = (o: Row) => `${SERVICE_TYPE_LABELS[o.serviceType]} — ${o.patientName} — ${ref(o)}`;

/** The section sees its work from the moment the patient chose it; a nurse,
 *  driver or doctor from dispatch. Only those are told it stopped. */
const sees = (p: { type: string }, o: Row) =>
  ["LAB", "PHARMACY", "RADIOLOGY"].includes(p.type) || o.timeline.some((t) => t.step === 3);

/** The address, phone or trip changed under whoever is already on the job. */
export async function tellProvidersEdited(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: SELECT });
  if (!order || !order.timeline.some((t) => t.step === 3)) return;
  const providers = await partnersOf(order);
  await notifyProviders(providers.map((p) => p.userId), "عُدّلت بيانات طلب مسند إليك", describe(order));
}

/** The patient called it off: whoever held the job, and the employee on it. */
export async function tellPatientCancelled(orderId: string, { doctorTold }: { doctorTold: boolean }) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: SELECT });
  if (!order) return;
  const providers = (await partnersOf(order)).filter((p) => sees(p, order) && !(doctorTold && p.type === "DOCTOR"));
  await notifyProviders(
    [...providers.map((p) => p.userId), ...(order.operationsEmployeeId ? [order.operationsEmployeeId] : [])],
    "ألغى المريض طلباً كان لديك",
    describe(order)
  );
}

/** The patient picked this section and booked it: theirs from this moment. */
export async function tellSectionBooked(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: SELECT });
  if (!order) return;
  const sections = (await partnersOf(order)).filter((p) => ["LAB", "PHARMACY", "RADIOLOGY"].includes(p.type));
  await notifyProviders(sections.map((p) => p.userId), "طلب جديد من مريض", describe(order));
}

/* --------------------------------- price ---------------------------------- */

/** Price an order now that someone holds it. The reason it could not, or null. */
async function priceNow(orderId: string): Promise<string | null> {
  try {
    await priceOrder({ orderId, couponCode: await couponOf(orderId) });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "تعذّر تسعير الطلب";
  }
}

/* --------------------------------- accept --------------------------------- */

/**
 * «قبول». A provider the patient already chose is sent the order in the same
 * press: accepting used to stop short, the dispatch screen read «معيَّن لهذا
 * الطلب» with nothing to press, and the nurse never heard of it.
 */
export async function acceptOrder(params: { orderId: string; actorId: string }) {
  const before = await prisma.order.findFirst({ where: { id: params.orderId, deletedAt: null }, select: SELECT });
  const chosen = before ? await partnersOf(before) : [];

  const result = await withOrder(params.orderId, async (tx, order) => {
    allowed(order, ["NEW"], "لا يمكن قبول هذا الطلب");
    const held = PROVIDER_SLOTS_IN_PRECEDENCE.map((s) => order[s]).filter(Boolean);
    const ready = held.length > 0 && held.every((id) => chosen.some((p) => p.id === id && !unavailable(p)));
    await stampStep(tx, order.id, 2, params.actorId);
    if (ready) await stampStep(tx, order.id, 3, params.actorId);
    await tx.order.update({
      where: { id: order.id },
      data: { status: ready ? "ASSIGNED" : "ACCEPTED", operationsEmployeeId: ownedBy(order, params.actorId) },
    });
    return { order, dispatched: ready, stuck: held.length > 0 && !ready };
  });

  const pricingError = result.dispatched && result.order.totalAmount === null ? await priceNow(params.orderId) : null;
  // One press, one notice: the acceptance names whoever will come.
  await orderChanged(params.orderId, "ACCEPTED", result.dispatched ? chosen.map((p) => p.name).join("، ") : null);
  if (result.dispatched) {
    await notifyProviders(chosen.map((p) => p.userId), "طلب جديد مسند إليك", describe(result.order));
  }
  return {
    id: params.orderId,
    status: result.dispatched ? ("ASSIGNED" as const) : ("ACCEPTED" as const),
    dispatched: result.dispatched,
    pricingError,
    providerIssue: result.stuck ? "مقدم الخدمة الذي اختاره المريض غير متاح الآن — عيّن غيره" : null,
  };
}

/* ----------------------------- reject / cancel ---------------------------- */

async function stopOrder(params: {
  orderId: string;
  actorId: string;
  reason: string | null;
  note: string | null;
  kind: "reject" | "cancel";
}) {
  const reject = params.kind === "reject";
  const stopped = await withOrder(params.orderId, async (tx, order) => {
    // Already cancelled is what was asked for: a double tap is not an error.
    if (!reject && order.status === "CANCELLED") return null;
    if (reject) allowed(order, ["NEW", "ACCEPTED"], "لا يمكن رفض طلب بدأ تنفيذه — استخدم الإلغاء");
    else if (order.status === "COMPLETED") throw new OrderError("INVALID_TRANSITION", "لا يمكن إلغاء طلب مكتمل");

    await tx.order.update({
      where: { id: order.id },
      data: { status: "CANCELLED", operationsEmployeeId: ownedBy(order, params.actorId) },
    });
    await returnDocuments(tx, order.id);
    if (reject) {
      // Step 2 is the accept/reject decision.
      await stampStep(tx, order.id, 2, params.actorId, params.reason);
      await tx.orderTimeline.update({
        where: { orderId_step: { orderId: order.id, step: 2 } },
        data: { title: "تم رفض الطلب" },
      });
    }
    await logAction(
      {
        userId: params.actorId,
        action: `${reject ? "رفض" : "إلغاء"} الطلب ${order.orderNumber}`,
        entityType: "order",
        entityId: order.id,
        subject: order.orderNumber,
        details: {
          kind: params.kind,
          reason: params.reason,
          previousStatus: order.status,
          ...(params.note ? { note: params.note } : {}),
        },
      },
      tx
    );
    return order;
  });
  if (!stopped) return { id: params.orderId, status: "CANCELLED" as const, refund: null };

  // After the decision, not inside it: a failure in the wallet must leave the
  // order stopped, not revive it.
  await releaseCouponOnCancel(params.orderId);
  const what = reject ? "طلب مرفوض" : "طلب ملغي";
  const refund = await refundOrderToWallet({
    orderId: params.orderId,
    description: `استرجاع رسوم ${what}${params.reason ? ` — ${params.reason}` : ""}`,
  });
  await orderChanged(params.orderId, "CANCELLED", params.reason);

  const providers = (await partnersOf(stopped)).filter((p) => sees(p, stopped));
  await notifyProviders(providers.map((p) => p.userId), "أُلغي طلب كان مسنداً إليك", describe(stopped));
  return { id: params.orderId, status: "CANCELLED" as const, refund };
}

export const rejectOrder = (p: { orderId: string; actorId: string; reason: string | null; note: string | null }) =>
  stopOrder({ ...p, kind: "reject" });
export const cancelOrder = (p: { orderId: string; actorId: string; reason: string | null; note: string | null }) =>
  stopOrder({ ...p, kind: "cancel" });

/* ------------------------------ hold / resume ----------------------------- */

const LIVE: readonly OrderStatus[] = ["NEW", "ACCEPTED", "ASSIGNED", "IN_TRANSIT", "ARRIVED", "IN_PROGRESS"];

/** «تعليق» — with a reason the patient reads. Nobody works on it until «استئناف». */
export async function holdOrder(params: { orderId: string; actorId: string; reason: string; note: string | null }) {
  const held = await withOrder(params.orderId, async (tx, order) => {
    if (order.status === "DELAYED") throw new OrderError("INVALID_TRANSITION", "الطلب معلّق أصلاً");
    allowed(order, LIVE, "لا يمكن تعليق هذا الطلب");
    await tx.order.update({
      where: { id: order.id },
      data: { status: "DELAYED", operationsEmployeeId: ownedBy(order, params.actorId) },
    });
    await logAction(
      {
        userId: params.actorId,
        action: `تعليق الطلب ${order.orderNumber}`,
        entityType: "order",
        entityId: order.id,
        subject: order.orderNumber,
        details: {
          kind: "hold",
          reason: params.reason,
          previousStatus: order.status,
          ...(params.note ? { note: params.note } : {}),
        },
      },
      tx
    );
    return order;
  });
  await orderChanged(params.orderId, "DELAYED", params.reason);
  const providers = (await partnersOf(held)).filter((p) => sees(p, held));
  await notifyProviders(providers.map((p) => p.userId), "عُلِّق طلب مسند إليك — انتظر استئنافه", describe(held));
  return { id: params.orderId, status: "DELAYED" as const };
}

/**
 * Where a held order stood: what the hold recorded, or the last assignment made
 * while it waited — a new nurse must not resume at her predecessor's «في
 * الطريق». Else the rungs it holds.
 */
async function statusBeforeHold(tx: Tx, order: Row): Promise<OrderStatus> {
  const last = await tx.activityLog.findFirst({
    where: {
      entityType: "order",
      entityId: order.id,
      OR: ["hold", "assign"].map((kind) => ({ details: { path: ["kind"], equals: kind } })),
    },
    orderBy: { createdAt: "desc" },
    select: { details: true },
  });
  const said = (last?.details as { previousStatus?: string } | null)?.previousStatus;
  const steps = order.timeline.map((t) => t.step);
  const status = LIVE.find((s) => s === said) ?? statusAtStep(Math.max(1, ...steps));
  // Its provider refused, or was taken off it, while it waited.
  return !hasProvider(toLadder(order)) && status !== "NEW" ? "ACCEPTED" : status;
}

/** «استئناف» — back exactly where it stood. */
export async function resumeOrder(params: { orderId: string; actorId: string }) {
  const { order, status } = await withOrder(params.orderId, async (tx, order) => {
    allowed(order, ["DELAYED"], "هذا الطلب ليس معلّقاً");
    const status = await statusBeforeHold(tx, order);
    await tx.order.update({
      where: { id: order.id },
      data: { status, operationsEmployeeId: ownedBy(order, params.actorId) },
    });
    await logAction(
      {
        userId: params.actorId,
        action: `استئناف الطلب ${order.orderNumber}`,
        entityType: "order",
        entityId: order.id,
        subject: order.orderNumber,
        details: { kind: "resume", to: status },
      },
      tx
    );
    return { order, status };
  });
  await tellPatient(order, "استؤنف طلبك");
  const providers = (await partnersOf(order)).filter((p) => sees(p, order));
  await notifyProviders(providers.map((p) => p.userId), "استؤنف طلب مسند إليك", describe(order));
  return { id: params.orderId, status };
}

async function tellPatient(order: Row, title: string) {
  try {
    await notifyPatient(order.patientId, {
      title,
      body: `${SERVICE_TYPE_LABELS[order.serviceType]} — ${ref(order)}`,
      type: "order_update",
    });
  } catch (error) {
    console.error("[order-dispatch] patient notice", error instanceof Error ? error.message : error);
  }
}

/* --------------------------------- assign --------------------------------- */

const MOVING = ["IN_TRANSIT", "ARRIVED", "IN_PROGRESS"] as const satisfies readonly OrderStatus[];

/**
 * What the dispatch board works on: orders nobody has set out for, and those on
 * the move whose lab or pharmacy refused and was not replaced.
 */
export async function dispatchable(): Promise<Prisma.OrderWhereInput> {
  const moving = await prisma.order.findMany({
    where: { status: { in: [...MOVING] }, deletedAt: null },
    select: { id: true, ...Object.fromEntries(PROVIDER_SLOTS_IN_PRECEDENCE.map((s) => [s, true])) } as Record<"id" | ProviderSlot, true>,
  });
  const byId = new Map(moving.map((o) => [o.id, o]));
  const refusals = await prisma.incomingWork.findMany({
    where: { sourceType: "order", sourceId: { in: [...byId.keys()] }, rejectedAt: { not: null } },
    select: { sourceId: true, partner: { select: { type: true } } },
  });
  const short = refusals.filter((r) => byId.get(r.sourceId)![PROVIDER_SLOT[r.partner.type as ProviderRole]] === null);
  return {
    OR: [{ status: { in: ["ACCEPTED", "ASSIGNED", "DELAYED"] } }, { id: { in: short.map((r) => r.sourceId) } }],
  };
}

const APPOINTMENT_FOR: Partial<Record<ServiceType, "IN_PERSON" | "ONLINE">> = {
  IN_PERSON_CONSULT: "IN_PERSON",
  ONLINE_CONSULT: "ONLINE",
};

export type VisitSlot = { date: Date; time: string };

/**
 * «تعيين المنفّذ» — also «إرسال للمنفّذ» for one already on the order, and the
 * change from one provider to another.
 *
 * Changing used to rewrite one column. The appointment stayed with the doctor
 * who was replaced, the price stayed his, the steps of the nurse who had set
 * out stayed ticked for the one who had not, and a nurse given back an order
 * she had once accepted was never asked again.
 *
 * An order on hold stays on hold: only «استئناف» lifts it. Assigning used to,
 * silently — the reason for the hold was bypassed, and the provider already on
 * the order was still waiting for it to resume.
 */
export async function assignProvider(params: {
  orderId: string;
  role: ProviderRole;
  partnerId: string;
  actorId: string;
  confirmMismatch?: boolean;
  /** A doctor's free time, for a consultation nobody had fixed a time for. */
  slot?: VisitSlot | null;
}) {
  const column = PROVIDER_SLOT[params.role];
  const [partner, before] = await Promise.all([
    prisma.partner.findUnique({ where: { id: params.partnerId }, select: PROVIDER_SELECT }),
    prisma.order.findFirst({
      where: { id: params.orderId, deletedAt: null },
      select: { ...SELECT, governorate: { select: { name: true } } },
    }),
  ]);
  if (!before) throw new OrderError("NOT_FOUND", "الطلب غير موجود");
  if (!partner) throw new OrderError("NOT_FOUND", "الشريك غير موجود");
  if (partner.type !== params.role) throw new OrderError("RULE", "نوع الشريك لا يطابق المهمة");
  const reason = unavailable(partner);
  if (reason) throw new OrderError("RULE", reason);

  const doubts = mismatchOf(partner, before);
  if (doubts.length > 0 && !params.confirmMismatch) {
    throw new OrderError("CONFIRM_NEEDED", `${partner.name}: ${doubts.join("، ")} — أكّد التعيين إن كان مقصوداً`);
  }

  // Money already taken fixes the price. A new provider at another price means
  // giving it back and booking again, not quietly charging the difference.
  const oldPayer = payerOf(before);
  const newPayer = payerOf({ ...before, [column]: partner.id });
  if (before.paymentStatus === "PAID" && newPayer && newPayer !== oldPayer) {
    const quote = await quoteOrder(before, newPayer, await couponOf(before.id));
    if (!before.totalAmount?.equals(quote.totalAmount)) {
      throw new OrderError(
        "RULE",
        `دفع المريض ${formatCurrency(Number(before.totalAmount ?? 0))} وسعر ${partner.name} ${formatCurrency(
          Number(quote.totalAmount)
        )} — ألغِ الطلب ليُسترجع المبلغ ثم أنشئ طلباً جديداً`
      );
    }
  }

  const doctorId = partner.user.doctorProfile?.id ?? null;
  const visitType = APPOINTMENT_FOR[before.serviceType];
  const slot = params.slot && !before.appointment && params.role === "DOCTOR" && visitType && doctorId ? params.slot : null;
  if (params.slot && !slot) throw new OrderError("RULE", "هذا الطلب لا يُحجز بموعد جديد");
  if (slot) await assertBookable({ doctorId: doctorId!, type: visitType!, source: before.source, ...slot });

  const done = await withOrder(params.orderId, async (tx, order) => {
    if (order.status === "NEW") throw new OrderError("INVALID_TRANSITION", "اقبل الطلب أولاً ثم عيّن المنفّذ");
    // A lab may refuse after the nurse set out. Its empty place can be filled
    // while she goes on; changing someone at work needs «تعليق» first.
    const moving = (MOVING as readonly OrderStatus[]).includes(order.status);
    if (!moving) allowed(order, ["ACCEPTED", "ASSIGNED", "DELAYED"], "لا يمكن تعيين منفّذ لهذا الطلب");
    else if (order[column] !== null) {
      throw new OrderError("INVALID_TRANSITION", "بدأ العمل على هذا الطلب — علّقه أولاً لتغيير منفّذه");
    }
    // Decided above on what was read then.
    if (order.paymentStatus !== before.paymentStatus || PROVIDER_SLOTS_IN_PRECEDENCE.some((s) => order[s] !== before[s])) {
      throw new OrderError("INVALID_TRANSITION", RACED);
    }

    const current = order[column];
    const held = order.status === "DELAYED";
    const sentAlready = order.status === "ASSIGNED" || (held && order.timeline.some((t) => t.step === 3));
    // Unless it is to fix the time his consultation never had.
    if (current === partner.id && sentAlready && !slot) {
      throw new OrderError("INVALID_TRANSITION", "هذا المنفّذ معيَّن للطلب مسبقاً");
    }
    const replaced = current !== null && current !== partner.id;
    const steps = order.timeline.map((t) => t.step);
    if (replaced && steps.some((s) => s >= 8)) {
      throw new OrderError("INVALID_TRANSITION", "انتهت الخدمة على هذا الطلب — لا يمكن تغيير منفّذه");
    }
    if (replaced) {
      const sent = await tx.incomingWork.findFirst({
        where: { partnerId: current, sourceType: "order", sourceId: order.id, sentAt: { not: null }, rejectedAt: null },
        select: { id: true },
      });
      if (sent) throw new OrderError("INVALID_TRANSITION", "أنهى المنفّذ الحالي عمله على هذا الطلب — لا يمكن تغييره");
      // His «موافق» was for a job that is no longer his. A refusal stays on record.
      await tx.incomingWork.deleteMany({
        where: { partnerId: current, sourceType: "order", sourceId: order.id, rejectedAt: null },
      });
    }

    // The doctor's request goes where its order goes, or neither does.
    if (current !== partner.id && holdsDocuments(params.role)) {
      const stuck = await moveDocuments(tx, {
        orderId: order.id,
        role: params.role,
        from: current,
        to: partner,
        actorUserId: params.actorId,
      });
      if (stuck) throw new OrderError("INVALID_TRANSITION", stuck);
    }

    // Whoever comes now has not set out yet.
    const restart = replaced || !hasProvider(toLadder(order));
    // Where «استئناف» will put it: with whoever holds it now, never before them.
    const stood = held && !restart ? await statusBeforeHold(tx, order) : "ASSIGNED";
    const resumesAt = stood === "NEW" || stood === "ACCEPTED" ? "ASSIGNED" : stood;
    if (restart) await tx.orderTimeline.deleteMany({ where: { orderId: order.id, step: { gt: 3 } } });
    if (!steps.includes(2)) await stampStep(tx, order.id, 2, params.actorId);
    await stampStep(tx, order.id, 3, params.actorId);

    if (params.role === "DOCTOR" && doctorId) await moveVisit(tx, order, doctorId, slot, visitType);

    await tx.order.update({
      where: { id: order.id },
      data: {
        [column]: partner.id,
        status: moving || held ? order.status : "ASSIGNED",
        operationsEmployeeId: ownedBy(order, params.actorId),
        ...(slot ? { notes: [slotNote(slot.date, slot.time), order.notes].filter(Boolean).join(" — ") } : {}),
      },
    });
    await logAction(
      {
        userId: params.actorId,
        action: replaced ? `تغيير منفّذ الطلب ${order.orderNumber}` : `تعيين ${partner.name} للطلب ${order.orderNumber}`,
        entityType: "order",
        entityId: order.id,
        subject: order.orderNumber,
        ...(replaced ? { changes: { provider: { from: current, to: partner.id } } } : {}),
        details: {
          kind: "assign",
          partner: partner.name,
          ...(held ? { previousStatus: resumesAt } : {}),
          ...(doubts.length ? { confirmedDespite: doubts } : {}),
        },
      },
      tx
    );
    return {
      order,
      held,
      replacedId: replaced ? current : null,
      // Held on the way, it resumes on the way: its price is as fixed.
      underWay: moving || (held && (MOVING as readonly OrderStatus[]).includes(resumesAt)),
    };
  });

  // Once the work has started the agreed price stands, whoever joins it.
  const reprice =
    before.paymentStatus !== "PAID" && (before.totalAmount === null || (newPayer !== oldPayer && !done.underWay));
  const pricingError = reprice ? await priceNow(params.orderId) : null;

  const visit = slot ?? (done.order.appointment?.status === "scheduled" ? done.order.appointment : null);
  await orderChanged(
    params.orderId,
    "ASSIGNED",
    [partner.name, visit ? `${baghdadDayKey(visit.date)} ${visit.time}` : null, done.held ? "الطلب ما زال معلّقاً" : null]
      .filter(Boolean)
      .join(" — ")
  );
  await notifyProviders(
    [partner.userId],
    done.held ? "أُسند إليك طلب معلّق — انتظر استئنافه" : "طلب جديد مسند إليك",
    describe(done.order)
  );
  if (done.replacedId) {
    const old = await prisma.partner.findUnique({ where: { id: done.replacedId }, select: { userId: true } });
    if (old) await notifyProviders([old.userId], "أُسند طلبك إلى منفّذ آخر", describe(done.order));
  }
  const after = await prisma.order.findUniqueOrThrow({ where: { id: params.orderId }, select: { status: true, totalAmount: true } });
  return {
    id: params.orderId,
    status: after.status,
    totalAmount: after.totalAmount,
    pricingError,
    mismatch: doubts,
    /** Still on hold: nobody works on it until «استئناف». */
    held: done.held,
  };
}

/** The patient's visit follows the doctor, at the same time — if he is free. */
async function moveVisit(
  tx: Tx,
  order: Row,
  doctorId: string,
  slot: VisitSlot | null,
  type: "IN_PERSON" | "ONLINE" | undefined
) {
  const visit = order.appointment;
  if (slot && type) {
    await lockDoctor(tx, doctorId);
    if (await slotTaken(tx, { doctorId, ...slot })) throw new SlotError(409, SLOT_TAKEN);
    await tx.appointment.create({
      data: {
        doctorId,
        patientId: order.patientId,
        type,
        date: slotInstant(slot.date, slot.time) ?? slot.date,
        time: slot.time,
        source: order.source,
        orderId: order.id,
        // The same doctor given a time is not priced again.
        price: order.totalAmount,
      },
    });
    return;
  }
  if (visit?.status !== "scheduled" || visit.doctorId === doctorId) return;
  await lockDoctor(tx, doctorId);
  if (await slotTaken(tx, { doctorId, date: visit.date, time: visit.time, exceptId: visit.id })) {
    throw new SlotError(409, `للطبيب الجديد موعد آخر في وقت المريض (${baghdadDayKey(visit.date)} ${visit.time}) — اختر طبيباً آخر`);
  }
  await tx.appointment.update({ where: { id: visit.id }, data: { doctorId } });
}

/* -------------------------------- hand over ------------------------------- */

/** Seen longer ago than this, a colleague is not at the desk. `lastSeenAt`
 *  moves about once a minute while a screen is open. */
export const ABSENT_AFTER_MS = 15 * 60_000;

export type Presence = "AVAILABLE" | "BUSY" | "ON_BREAK" | "ABSENT";

export function presenceOf(
  u: { isActive: boolean; lastSeenAt: Date | null; employeeStatus: { availability: string } | null },
  now = Date.now()
): Presence {
  if (!u.isActive || !u.lastSeenAt || now - u.lastSeenAt.getTime() > ABSENT_AFTER_MS) return "ABSENT";
  return (u.employeeStatus?.availability as Presence | undefined) ?? "AVAILABLE";
}

/**
 * «تحويل» to a colleague, or «استلام» — taking over the order of one who is
 * away. An employee on a break or off for the day used to hold their orders for
 * good: nobody but the admin could move them.
 */
export async function transferOrder(params: { orderId: string; actorId: string; isAdmin: boolean; targetId: string }) {
  const people = await prisma.user.findMany({
    where: { id: { in: [params.targetId, params.actorId] } },
    select: { id: true, name: true, role: true, isActive: true, deletedAt: true },
  });
  const target = people.find((u) => u.id === params.targetId);
  const actor = people.find((u) => u.id === params.actorId);
  if (!target || !target.isActive || target.deletedAt) throw new OrderError("NOT_FOUND", "الموظف غير موجود");
  if (target.role !== "OPERATIONS" && target.role !== "SUPER_ADMIN") {
    throw new OrderError("RULE", "لا يمكن تحويل الطلب إلى هذا المستخدم");
  }
  const taking = params.targetId === params.actorId;

  const { order, from } = await withOrder(params.orderId, async (tx, order) => {
    if (order.status === "COMPLETED" || order.status === "CANCELLED") {
      throw new OrderError("INVALID_TRANSITION", "انتهى هذا الطلب — لا حاجة لتحويله");
    }
    const ownerId = order.operationsEmployeeId;
    if (ownerId === params.targetId) {
      throw new OrderError("RULE", taking ? "هذا الطلب لديك أصلاً" : "الطلب لدى هذا الموظف أصلاً");
    }
    const owner = ownerId
      ? await tx.user.findUnique({
          where: { id: ownerId },
          select: { name: true, isActive: true, lastSeenAt: true, employeeStatus: { select: { availability: true } } },
        })
      : null;
    const away = !owner || ["ABSENT", "ON_BREAK"].includes(presenceOf(owner));
    if (!params.isAdmin && ownerId && ownerId !== params.actorId && !away) {
      throw new OrderError("FORBIDDEN", `هذا الطلب لدى ${owner?.name ?? "موظف آخر"} وهو متواجد — اطلب منه تحويله`);
    }
    await tx.order.update({ where: { id: order.id }, data: { operationsEmployeeId: params.targetId } });
    await logAction(
      {
        userId: params.actorId,
        action: taking ? `استلام الطلب ${order.orderNumber}` : `تحويل الطلب ${order.orderNumber} إلى ${target.name ?? "موظف"}`,
        entityType: "order",
        entityId: order.id,
        subject: order.orderNumber,
        changes: { owner: { from: owner?.name ?? null, to: target.name } },
      },
      tx
    );
    return { order, from: ownerId };
  });

  if (!taking) {
    await notifyProviders([target.id], "حُوِّل إليك طلب", `من ${actor?.name ?? "موظف"} — ${describe(order)}`);
  } else if (from) {
    await notifyProviders([from], "استلم زميلك طلباً كان لديك", `${actor?.name ?? "موظف"} — ${describe(order)}`);
  }
  return { id: params.orderId, operationsEmployeeId: params.targetId };
}

