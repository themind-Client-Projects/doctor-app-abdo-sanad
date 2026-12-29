import { logAction } from "./audit";
import type { OrderStatus, Prisma } from "@prisma/client";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import type { Identity } from "@/lib/api-auth";
import { PROVIDER_SLOT, PROVIDER_SLOTS_IN_PRECEDENCE, isProviderRole } from "@/lib/order-slots";
import { TRIP_TYPE_LABELS } from "@/lib/choices";
import { SERVICE_TYPE_LABELS, labelOf } from "@/lib/labels";
import {
  FIELD_PASS_OVER,
  FIELD_STEPS,
  OrderError,
  TIMELINE_STEPS,
  advanceOrder,
  CASH_DUE_DAYS,
} from "@/server/services/orders";
import { settleOrder } from "@/server/services/commission";
import { orderSender, type IncomingSender } from "@/server/services/incoming-work";
import { notifyProviders } from "./order-dispatch";
import { orderChanged } from "./patient-notices";

/**
 * The nurse's and driver's work — owner's answers #33–#38.
 *
 * #33: an assigned order arrives as a notice — patient, service, address,
 *      amount (and, for a trip, where from and where to) — with «موافق» and
 *      «غير موافق». Only once accepted does it join زياراتي / رحلاتي with its
 *      full details.
 * #35: «غير موافق» sends it straight back to the call centre, with a quick
 *      reason, and the refusal stays on the provider's record for the admin.
 * #37: the ladder is the owner's five — مقبول ← في الطريق ← وصلت ← قيد التنفيذ
 *      ← مكتمل — no «تم التواصل», no result steps (the user's call, 2026-12-17).
 * #38: «مكتمل» asks «تم استلام المبلغ النقدي من المريض: [المبلغ]», and the
 *      confirmation is what records the cash and settles the order.
 *
 * Acceptance and refusal reuse `IncomingWork` (the sections' table): a press of
 * «موافق» is its `receivedAt`, a refusal its `rejectedAt` with the reason. One
 * record of "who was offered this work and what they said" for every provider.
 */

export const FIELD_ROLES = ["NURSE", "DRIVER"] as const;
export type FieldRole = (typeof FIELD_ROLES)[number];

/** «مشغول / خارج المنطقة / ظرف طارئ» — #35, the owner's own list. */
export const FIELD_DECLINE_REASONS = {
  busy: "مشغول",
  out_of_area: "خارج المنطقة",
  emergency: "ظرف طارئ",
} as const;
export type FieldDeclineReason = keyof typeof FIELD_DECLINE_REASONS;

/**
 * How long a nurse or driver has to hand collected cash back — 7 days from
 * collection (the user's call, 2026-12-17; the owner named no period). After
 * that the debt reads «متأخر» on the admin's wallets screen.
 */
export { CASH_DUE_DAYS } from "@/server/services/orders";

export class FieldWorkError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422,
    message: string
  ) {
    super(message);
    this.name = "FieldWorkError";
  }
}

const fail = (status: FieldWorkError["status"], message: string): never => {
  throw new FieldWorkError(status, message);
};

function isFieldRole(role: string): role is FieldRole {
  return (FIELD_ROLES as readonly string[]).includes(role);
}

/** The caller's slot and partner, or a 403. */
function fieldScope(identity: Identity) {
  if (!isFieldRole(identity.role) || !identity.partnerId) fail(403, "هذه الشاشة للممرض والسائق");
  const role = identity.role as FieldRole;
  return { role, partnerId: identity.partnerId!, slot: PROVIDER_SLOT[role] };
}

/**
 * An order already moving was accepted before «موافق» existed — the provider
 * set off, arrived or started. It is not offered to them again as a notice.
 */
const MOVING: readonly OrderStatus[] = ["IN_TRANSIT", "ARRIVED", "IN_PROGRESS"];
const isMoving = (status: OrderStatus) => MOVING.includes(status);

/** What deciding "did THIS provider say yes" needs of an order. */
const ACCEPTANCE_SELECT = {
  id: true,
  status: true,
  assignedDoctorId: true,
  assignedLabId: true,
  assignedPharmacyId: true,
  assignedRadiologyId: true,
  assignedNurseId: true,
  assignedDriverId: true,
  timeline: { select: { step: true, completedBy: true } },
} satisfies Prisma.OrderSelect;
type AcceptanceRow = Prisma.OrderGetPayload<{ select: typeof ACCEPTANCE_SELECT }>;

/**
 * An order on the move with no «موافق» on record was taken before the button
 * existed — but only its own provider's setting off says so. On a taxi with a
 * nurse aboard the driver's «في الطريق» counted as the nurse's yes: she got no
 * notice, read the patient's phone, could no longer refuse, and could finish
 * the trip and carry its cash.
 */
function setOffHimself(o: AcceptanceRow, identity: Identity): boolean {
  if (o.timeline.some((t) => t.step >= 5 && t.completedBy === identity.userId)) return true;
  const alone = PROVIDER_SLOTS_IN_PRECEDENCE.filter((s) => o[s] !== null).length === 1;
  return alone && (isMoving(o.status) || o.status === "COMPLETED" || o.timeline.some((t) => t.step >= 5));
}

/** Of these orders, the ones this provider has said yes to. */
export async function acceptedOrderIds(identity: Identity, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const [works, orders] = await Promise.all([
    prisma.incomingWork.findMany({
      where: {
        partnerId: identity.partnerId ?? "",
        sourceType: "order",
        sourceId: { in: ids },
        rejectedAt: null,
        receivedAt: { not: null },
      },
      select: { sourceId: true },
    }),
    prisma.order.findMany({ where: { id: { in: ids } }, select: ACCEPTANCE_SELECT }),
  ]);
  return new Set([
    ...works.map((w) => w.sourceId),
    ...orders.filter((o) => setOffHimself(o, identity)).map((o) => o.id),
  ]);
}

/* --------------------------------- reads ---------------------------------- */

const SELECT = {
  id: true,
  orderNumber: true,
  patientName: true,
  patientPhone: true,
  serviceType: true,
  status: true,
  area: true,
  address: true,
  notes: true,
  intake: true,
  totalAmount: true,
  currency: true,
  paymentStatus: true,
  paymentMethod: true,
  createdAt: true,
  updatedAt: true,
  destinationGovernorateId: true,
  destinationArea: true,
  destinationLandmark: true,
  tripType: true,
  companionServices: true,
  cashCollectedAt: true,
  operationsEmployeeId: true,
  governorate: { select: { name: true } },
  referringPartner: { select: { name: true, type: true } },
  timeline: { select: { step: true, completedAt: true, completedBy: true }, orderBy: { step: "asc" } },
} satisfies Prisma.OrderSelect;

type Row = Prisma.OrderGetPayload<{ select: typeof SELECT }>;

export type FieldTab = "incoming" | "current" | "done";

export type FieldRow = {
  id: string;
  orderNumber: string;
  patientName: string;
  /** Hidden on a notice: #33 lists name, service, address and amount, and a
   *  phone number belongs with the work once it is accepted. */
  patientPhone: string | null;
  service: string;
  serviceType: string;
  address: string | null;
  destination: string | null;
  tripType: string | null;
  companionServices: string | null;
  notes: string | null;
  /** What the patient filled in — the car, the passengers, the care needed. */
  intake: Prisma.JsonValue;
  /** The car, the passengers and the plan, on a notice too — they are the job
   *  being decided on. The rest of the form is the patient's own words. */
  trip: { vehicleType: string | null; passengerCount: string | null; tripPlan: string | null };
  amount: number | null;
  currency: string;
  /** Already paid from the wallet — «مكتمل» then asks about no cash. */
  prepaid: boolean;
  requestedAt: Date;
  acceptedAt: Date | null;
  arrivedAt: Date | null;
  completedAt: Date | null;
  cashCollectedAt: Date | null;
  sender: IncomingSender | null;
  status: string;
  /** «معلّق» by the call centre — shown, and nothing on it can be pressed. */
  held: boolean;
  /** The rung this provider presses next, or `complete`, or nothing. */
  next: { code: string; label: string } | null;
};

const NEXT_LABEL: Record<string, string> = {
  IN_TRANSIT: "في الطريق",
  ARRIVED: "وصلت",
  STARTED: "قيد التنفيذ",
  COMPLETE: "مكتمل",
};

/** The next of the five rungs, from the steps the timeline holds. */
export function nextFieldStep(steps: readonly number[], status: string): { code: string; label: string } | null {
  if (status === "COMPLETED" || status === "CANCELLED" || status === "DELAYED") return null;
  const done = new Set(steps);
  for (const code of FIELD_STEPS) {
    const step = TIMELINE_STEPS.find((s) => s.code === code)!.step;
    if (!done.has(step)) return { code, label: NEXT_LABEL[code] };
  }
  return { code: "COMPLETE", label: NEXT_LABEL.COMPLETE };
}

export async function listFieldWork(identity: Identity, tab: FieldTab): Promise<FieldRow[]> {
  const { partnerId, slot } = fieldScope(identity);

  // A notice reaches the provider once the call centre has DISPATCHED the
  // order (ASSIGNED). One still NEW or merely ACCEPTED — a patient's booking
  // the call centre has yet to confirm (#40) — is not theirs to act on yet:
  // the ladder would refuse «في الطريق» before dispatch, as it always has.
  const where: Prisma.OrderWhereInput =
    tab === "done"
      ? { [slot]: partnerId, deletedAt: null, status: "COMPLETED" }
      : { [slot]: partnerId, deletedAt: null, status: { in: ["ASSIGNED", "DELAYED", ...MOVING] } };

  const rows = await prisma.order.findMany({
    where,
    select: SELECT,
    orderBy: tab === "done" ? { updatedAt: "desc" } : { createdAt: "desc" },
    take: 100,
  });

  const ids = rows.map((r) => r.id);
  const [yes, receipts] = await Promise.all([
    acceptedOrderIds(identity, ids),
    prisma.incomingWork.findMany({
      where: { partnerId, sourceType: "order", sourceId: { in: ids }, rejectedAt: null, receivedAt: { not: null } },
      select: { sourceId: true, receivedAt: true },
    }),
  ]);
  const receivedAt = new Map(receipts.map((w) => [w.sourceId, w.receivedAt]));

  // Held before it was dispatched, an order is not theirs yet: holding it used
  // to be what first showed it to the nurse.
  const picked = rows.filter((r) =>
    tab === "incoming" ? !yes.has(r.id) && r.status !== "DELAYED" : tab === "current" ? yes.has(r.id) : true
  );

  const [names, users] = await Promise.all([governorateNames(picked), senders(picked)]);

  return picked.map((r) => {
    const at = (step: number) => r.timeline.find((t) => t.step === step)?.completedAt ?? null;
    const notice = !yes.has(r.id);
    const form = (r.intake && typeof r.intake === "object" && !Array.isArray(r.intake) ? r.intake : {}) as Record<
      string,
      unknown
    >;
    const fact = (key: string) =>
      typeof form[key] === "string" || typeof form[key] === "number" ? String(form[key]) : null;
    return {
      id: r.id,
      orderNumber: r.orderNumber,
      patientName: r.patientName,
      patientPhone: notice ? null : r.patientPhone,
      service: labelOf(SERVICE_TYPE_LABELS, r.serviceType),
      serviceType: r.serviceType,
      address: [r.governorate?.name, r.area, r.address].filter(Boolean).join(" · ") || null,
      destination:
        [r.destinationGovernorateId ? names.get(r.destinationGovernorateId) : null, r.destinationArea, r.destinationLandmark]
          .filter(Boolean)
          .join(" · ") || null,
      tripType: r.tripType ? (TRIP_TYPE_LABELS[r.tripType as keyof typeof TRIP_TYPE_LABELS] ?? r.tripType) : null,
      companionServices: r.companionServices,
      notes: notice ? null : r.notes,
      intake: notice ? null : formFor(identity.role, r.intake),
      trip: {
        vehicleType: fact("vehicleType"),
        passengerCount: fact("passengerCount"),
        tripPlan: fact("tripPlan"),
      },
      amount: r.totalAmount === null ? null : Number(r.totalAmount),
      currency: r.currency,
      prepaid: r.paymentStatus === "PAID",
      requestedAt: r.createdAt,
      acceptedAt: receivedAt.get(r.id) ?? null,
      arrivedAt: at(6),
      completedAt: at(11),
      cashCollectedAt: r.cashCollectedAt,
      sender: notice ? null : orderSender({ ...r, timeline: r.timeline.filter((t) => t.step === 1) }, users),
      status: r.status,
      held: r.status === "DELAYED",
      next: notice ? null : nextFieldStep(r.timeline.map((t) => t.step), r.status),
    };
  });
}

/** What waits for «موافق». The notice itself shows the name, the service, the
 *  address, the destination and the amount (#33), so no endpoint hides those. */
const HIDDEN = ["patientPhone", "notes", "intake"] as const;

/** Who else is on the order and who runs it: the call centre's to know. */
const NOT_THE_PROVIDERS = [
  ...PROVIDER_SLOTS_IN_PRECEDENCE,
  "referringPartnerId",
  "operationsEmployeeId",
  "cashCollectedById",
  "entitlementId",
] as const;

/** What a trip's own form asks. */
const TRIP_FACTS = ["vehicleType", "passengerCount", "tripPlan"] as const;

/**
 * The patient's form, as this role may read it. One order can carry a nurse and
 * a driver: the driver takes the patient there, and «الحالة الصحية» is not his.
 */
function formFor(role: Identity["role"], intake: Prisma.JsonValue | undefined) {
  if (role !== "DRIVER" || !intake || typeof intake !== "object" || Array.isArray(intake)) return intake ?? null;
  const facts = TRIP_FACTS.filter((k) => k in intake).map((k) => [k, intake[k]]);
  return facts.length > 0 ? (Object.fromEntries(facts) as Prisma.JsonObject) : null;
}

/**
 * `/api/orders` as a provider reads it: the job, and nobody else's part in it.
 *
 * It serves the orders a nurse or driver sees as notices, so it keeps back the
 * same things until «موافق».
 */
export async function asProviderSees<T extends { id: string; patientPhone: string; intake?: Prisma.JsonValue }>(
  identity: Identity,
  rows: T[]
): Promise<(Omit<T, "patientPhone"> & { patientPhone: string | null })[]> {
  if (rows.length === 0) return [];
  const own = isProviderRole(identity.role) ? PROVIDER_SLOT[identity.role] : null;
  const yes = isFieldRole(identity.role) ? await acceptedOrderIds(identity, rows.map((r) => r.id)) : null;
  const blank = (r: T, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => k in r && k !== own).map((k) => [k, null]));
  return rows.map((r) => ({
    ...r,
    intake: formFor(identity.role, r.intake),
    ...blank(r, NOT_THE_PROVIDERS),
    ...(yes && !yes.has(r.id) ? blank(r, HIDDEN) : {}),
  }));
}

/**
 * The home page's three counts, by the same rule the tabs list by: what waits
 * on «موافق», what is running, and what was finished since `from` — read off
 * the completion itself, so yesterday's order finished today is today's.
 */
export async function countFieldWork(identity: Identity, from: Date) {
  const { partnerId, slot } = fieldScope(identity);
  const [open, done] = await Promise.all([
    prisma.order.findMany({
      where: { [slot]: partnerId, deletedAt: null, status: { in: ["ASSIGNED", "DELAYED", ...MOVING] } },
      select: { id: true, status: true },
    }),
    prisma.order.count({
      where: {
        [slot]: partnerId,
        deletedAt: null,
        status: "COMPLETED",
        timeline: { some: { step: 11, completedAt: { gte: from } } },
      },
    }),
  ]);
  const yes = await acceptedOrderIds(identity, open.map((o) => o.id));
  const waiting = open.filter((o) => !yes.has(o.id) && o.status !== "DELAYED").length;
  return { waiting, current: yes.size, done, today: waiting + yes.size + done };
}

async function governorateNames(rows: Row[]) {
  const ids = [...new Set(rows.map((r) => r.destinationGovernorateId).filter(Boolean))] as string[];
  if (ids.length === 0) return new Map<string, string>();
  const govs = await prisma.governorate.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  return new Map(govs.map((g) => [g.id, g.name]));
}

async function senders(rows: Row[]) {
  const ids = [
    ...new Set(
      rows.flatMap((r) => [r.timeline.find((t) => t.step === 1)?.completedBy, r.operationsEmployeeId]).filter(Boolean)
    ),
  ] as string[];
  const users = ids.length
    ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, role: true } })
    : [];
  return new Map(users.map((u) => [u.id, u]));
}

/* -------------------------------- actions --------------------------------- */

type Tx = Prisma.TransactionClient;

/** The order, if it sits in this provider's slot and is still live. */
async function mine(identity: Identity, orderId: string, db: Tx = prisma) {
  const { partnerId, slot, role } = fieldScope(identity);
  const order = await db.order.findFirst({
    where: { id: orderId, deletedAt: null, [slot]: partnerId },
    select: {
      ...ACCEPTANCE_SELECT,
      orderNumber: true,
      totalAmount: true,
      paymentStatus: true,
      patientName: true,
      operationsEmployeeId: true,
    },
  });
  // Someone else's order is the same 404 as no order — ids cannot be probed.
  if (!order) fail(404, "الطلب غير موجود");
  if (order!.status === "CANCELLED" || order!.status === "COMPLETED") fail(409, "هذا الطلب لم يعد قائماً");
  // «تعليق» stops the work, not only the screen: the next press used to lift it.
  if (order!.status === "DELAYED") fail(409, "الطلب معلّق من مركز الاتصال — انتظر استئنافه");
  const work = await db.incomingWork.findFirst({
    where: { partnerId, sourceType: "order", sourceId: orderId, rejectedAt: null },
    orderBy: { createdAt: "desc" },
  });
  return {
    order: order!,
    partnerId,
    slot,
    role,
    work,
    accepted: Boolean(work?.receivedAt) || setOffHimself(order!, identity),
  };
}

/**
 * The same, with the order's row locked until the decision is written.
 *
 * `IncomingWork` has no unique key, so two presses of «موافق» at once both found
 * nothing and both wrote a yes — and a «موافق» could cross a «غير موافق».
 */
function deciding<T>(
  identity: Identity,
  orderId: string,
  decide: (tx: Tx, found: Awaited<ReturnType<typeof mine>>) => Promise<T>
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
    return decide(tx, await mine(identity, orderId, tx));
  }, TX_OPTIONS);
}

/** A line in the provider's own «النشاط الأخير», and in the owner's log. */
const logged = (
  tx: Tx,
  identity: Identity,
  order: { id: string; orderNumber: string },
  action: string,
  details?: Record<string, unknown>
) =>
  logAction(
    { userId: identity.userId, action, entityType: "order", entityId: order.id, subject: order.orderNumber, details },
    tx
  );

const notOfferedYet = (status: OrderStatus) => status !== "ASSIGNED" && !isMoving(status);
const NOT_OFFERED = "لم يؤكد مركز الاتصال هذا الطلب بعد";

/** «موافق» — #33. The order joins زياراتي / رحلاتي. */
export async function acceptFieldOrder(identity: Identity, orderId: string, now = new Date()) {
  await deciding(identity, orderId, async (tx, { order, partnerId, work, accepted }) => {
    if (accepted) fail(409, "قبلت هذا الطلب مسبقاً");
    if (notOfferedYet(order.status)) fail(409, NOT_OFFERED);
    const yes = { receivedAt: now, receivedById: identity.userId };
    if (work) await tx.incomingWork.update({ where: { id: work.id }, data: yes });
    else await tx.incomingWork.create({ data: { partnerId, sourceType: "order", sourceId: orderId, ...yes } });
    await logged(tx, identity, order, "الموافقة على طلب");
  });
}

/**
 * «غير موافق» — #35: «يعود الطلب فوراً إلى مركز الاتصال لإسناده لمزوّد آخر»,
 * with a reason from the owner's quick list, kept on the provider's record.
 *
 * Only before accepting: once the provider has said yes and set off, walking
 * away is a matter for the call centre, not a button.
 */
export async function declineFieldOrder(
  identity: Identity,
  orderId: string,
  reason: FieldDeclineReason,
  now = new Date()
) {
  const { order, partnerId } = await deciding(identity, orderId, async (tx, found) => {
    const { order, partnerId, slot, work, accepted } = found;
    if (accepted) fail(409, "قبلت هذا الطلب — اتصل بمركز الاتصال إن تعذّر عليك تنفيذه");
    if (notOfferedYet(order.status)) fail(409, NOT_OFFERED);

    const closing = { rejectedAt: now, rejectedById: identity.userId, rejectReason: FIELD_DECLINE_REASONS[reason] };
    if (work) await tx.incomingWork.update({ where: { id: work.id }, data: closing });
    else await tx.incomingWork.create({ data: { partnerId, sourceType: "order", sourceId: orderId, ...closing } });

    // Back to the dispatch board. If nobody else holds a part of the order,
    // ASSIGNED would now be untrue — it awaits a provider again.
    const othersHeld = PROVIDER_SLOTS_IN_PRECEDENCE.some((s) => s !== slot && order[s] !== null);
    await tx.order.update({
      where: { id: orderId },
      data: { [slot]: null, ...(order.status === "ASSIGNED" && !othersHeld ? { status: "ACCEPTED" } : {}) },
    });
    // Nobody is assigned any more, so the timeline must not say somebody is.
    if (!othersHeld) await tx.orderTimeline.deleteMany({ where: { orderId, step: { gte: 3 } } });
    await logged(tx, identity, order, "رفض طلب", { reason: FIELD_DECLINE_REASONS[reason] });
    return found;
  });

  // The order went back to «مقبول» and no one was told: it waited until an
  // employee happened to notice.
  if (order.operationsEmployeeId) {
    const me = await prisma.partner.findUnique({ where: { id: partnerId }, select: { name: true } });
    await notifyProviders(
      [order.operationsEmployeeId],
      "رفض المنفّذ الطلب — عيّن غيره",
      `${me?.name ?? "المنفّذ"}: ${FIELD_DECLINE_REASONS[reason]} — ${order.patientName} — #${order.orderNumber.slice(-8)}`
    );
  }
}

/** في الطريق / وصلت / قيد التنفيذ — #37, after «موافق» only. #34: «وصلت» stamps the arrival time. */
export async function advanceFieldOrder(identity: Identity, orderId: string, step: (typeof FIELD_STEPS)[number]) {
  const { order, accepted, slot, partnerId } = await mine(identity, orderId);
  if (!accepted) fail(409, "اضغط «موافق» أولاً");
  try {
    return await advanceOrder({
      orderId,
      stepCode: step,
      actorId: identity.userId,
      mayPassOver: FIELD_PASS_OVER,
      alongside: async (tx) => {
        // The call centre may have handed it to someone else since it was read.
        const held = await tx.order.count({ where: { id: orderId, [slot]: partnerId } });
        if (held === 0) fail(404, "الطلب غير موجود");
        await logged(tx, identity, order, `تحديث مرحلة طلب إلى «${NEXT_LABEL[step]}»`);
      },
    });
  } catch (error) {
    if (error instanceof OrderError) fail(409, error.message);
    throw error;
  }
}

/** `settled` — nothing of this order's money is left to distribute. */
export type CompletionResult = { settled: boolean; settlementError: string | null; cashCollected: boolean };

/**
 * «مكتمل» — #38: «تظهر له نافذة تأكيد سريعة: (تم استلام المبلغ النقدي من المريض:
 * [المبلغ])؛ وبمجرد تأكيده للاستلام، يعتمد النظام التحصيل ويُجري تقسيم النسب آلياً
 * في المحفظة فوراً».
 *
 * This is the missing half of "money in before money out". Settlement has
 * refused every unpaid order since it was found paying commission on cash the
 * platform never received — and nothing could ever mark a cash order paid, so
 * no nurse or driver was ever paid. The provider's confirmation is that
 * collection.
 *
 * In ONE transaction, guarded on the state it was decided against:
 *  - the order is completed (its last rung, with the rungs a field provider
 *    never takes left empty — never stamped);
 *  - a cash order becomes PAID, with who collected it and when;
 *  - the cash becomes a debt on the collector — the WHOLE amount, because the
 *    whole amount is in their hand. Settlement then credits their own share to
 *    their wallet like anyone's, and #39's wallet shows the two side by side;
 *    the admin nets them when the cash is handed back. Charging only the
 *    platform's part would have made the provider's share payable twice.
 *
 * Settlement runs after, best-effort, exactly as it does for operations: the
 * service was delivered and the cash is recorded either way. A failure (an
 * expired contract, say) is reported, and `POST /api/orders/[id]/settle`
 * retries it.
 *
 * With two providers on one order, whoever presses «مكتمل» confirms the cash
 * and carries the debt (the user's call, 2026-12-17).
 */
export async function completeByProvider(
  identity: Identity,
  orderId: string,
  input: { cashReceived?: boolean; note?: string },
  now = new Date()
): Promise<CompletionResult> {
  const completedStep = TIMELINE_STEPS.find((s) => s.code === "COMPLETED")!;
  const { byCash: cash, free } = await deciding(identity, orderId, async (tx, { order, partnerId, accepted }) => {
    if (!accepted) fail(409, "اضغط «موافق» أولاً");
    const started = TIMELINE_STEPS.find((s) => s.code === "STARTED")!.step;
    if (!order.timeline.some((t) => t.step === started) || order.status !== "IN_PROGRESS") {
      fail(409, "اضغط «قيد التنفيذ» قبل «مكتمل»");
    }
    if (order.totalAmount === null) fail(422, "الطلب غير مسعّر — اتصل بمركز الاتصال قبل الإكمال");
    // A discount can bring the price to 0: no cash, no debt, nothing to settle.
    const free = order.totalAmount!.lessThanOrEqualTo(0);
    const byCash = order.paymentStatus !== "PAID" && !free;
    if (byCash && input.cashReceived !== true) fail(422, "أكّد استلام المبلغ النقدي من المريض");

    await tx.orderTimeline.create({
      data: {
        orderId,
        step: completedStep.step,
        title: completedStep.title,
        description: input.note?.trim() || null,
        completedAt: now,
        completedBy: identity.userId,
      },
    });
    const n = await tx.order.updateMany({
      where: { id: orderId, status: "IN_PROGRESS", paymentStatus: order.paymentStatus },
      data: {
        status: "COMPLETED",
        ...(free ? { paymentStatus: "PAID" } : {}),
        ...(byCash ? { paymentStatus: "PAID", cashCollectedById: identity.userId, cashCollectedAt: now } : {}),
      },
    });
    if (n.count === 0) fail(409, "تغيّر الطلب للتو — حدّث الصفحة");

    if (byCash) {
      await tx.debt.create({
        data: {
          partnerId,
          orderId,
          amount: order.totalAmount!,
          reason: `تحصيل نقدي — طلب #${order.orderNumber.slice(-8)}`,
          dueDate: new Date(now.getTime() + CASH_DUE_DAYS * 24 * 60 * 60 * 1000),
        },
      });
      await logged(tx, identity, order, "تسجيل تحصيل نقدي لطلب", { amount: order.totalAmount!.toString(), partnerId });
    }
    await logged(tx, identity, order, "إكمال طلب");
    return { byCash, free };
  });

  await orderChanged(orderId, "COMPLETED");
  if (free) return { settled: true, settlementError: null, cashCollected: false };

  try {
    await settleOrder(orderId, identity.userId);
    return { settled: true, settlementError: null, cashCollected: cash };
  } catch (error) {
    return {
      settled: false,
      settlementError: error instanceof Error ? error.message : "فشل في التسوية",
      cashCollected: cash,
    };
  }
}

/**
 * Is this a real governorate? `Order.destinationGovernorateId` is a plain
 * column — the order's one relation to Governorate is the pickup side — so
 * the three writers of a trip check it here instead of by a foreign key.
 */
export async function isKnownGovernorate(id: string | undefined): Promise<boolean> {
  if (!id) return true;
  return (await prisma.governorate.findUnique({ where: { id }, select: { id: true } })) !== null;
}
