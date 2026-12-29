import type { OrderStatus, Prisma, ServiceType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { TIMELINE_STEPS } from "@/lib/order-ladder";
import { formatCurrency } from "@/lib/format";
import { PROVIDER_SLOTS_IN_PRECEDENCE } from "@/lib/order-slots";
import { paperLapsed } from "@/lib/clinical-stages";
import { logAction } from "@/server/services/audit";
import { liveComplex } from "@/server/services/complex-membership";
import { notifyProviders } from "@/server/services/order-dispatch";
import { priceOrder, releaseCouponOnCancel } from "@/server/services/orders";
import { orderChanged } from "@/server/services/patient-notices";
import { readBody, summaryOf } from "@/server/services/prescription-docs";

/**
 * The orders a doctor's document opens.
 *
 * A lab or radiology request was worked on, and its result sent, with no order
 * anywhere: nobody was billed and the patient never saw a price. Now «استلمت»
 * opens ONE order for the section, as it does for a referral (#28).
 *
 * An order made here carries `intake.fromPrescriptionId`. That is what tells it
 * from an order the document merely hangs on — a visit, or a booking the
 * patient made — which withdrawing the document must never cancel.
 *
 * No referring doctor's share is recorded: the owner has not ruled on one for
 * these requests.
 */

const SECTION = {
  LAB: { slot: "assignedLabId", service: "LAB_TEST", booked: ["LAB_TEST", "HOME_LAB_TEST", "HOME_BLOOD_DRAW"] },
  RADIOLOGY: { slot: "assignedRadiologyId", service: "RADIOLOGY", booked: ["RADIOLOGY"] },
} as const satisfies Record<
  string,
  { slot: "assignedLabId" | "assignedRadiologyId"; service: ServiceType; booked: readonly ServiceType[] }
>;
type SectionKind = keyof typeof SECTION;

type Tx = Prisma.TransactionClient;
const ref = (orderNumber: string) => `#${orderNumber.slice(-8)}`;

/** Was this order made from this document, or only linked to it? */
export const madeFrom = (intake: unknown, documentId: string) =>
  (intake as { fromPrescriptionId?: unknown } | null)?.fromPrescriptionId === documentId;

const NOT_STARTED: readonly OrderStatus[] = ["NEW", "ACCEPTED", "ASSIGNED"];
/** May withdrawing the document take its order with it? */
export const withdrawable = (o: { status: OrderStatus; paymentStatus: string }) =>
  o.status === "CANCELLED" || (NOT_STARTED.includes(o.status) && o.paymentStatus !== "PAID");

export type RequestOrder = { id: string; opened: boolean };

/**
 * «استلمت» on a doctor's lab or radiology request. Inside the caller's
 * transaction, so the request moving and its order appearing are one event; the
 * request's row is already locked by that move, which is what makes a double
 * press open one.
 *
 * Null when there is nothing to open: another kind, or a document that already
 * has its order.
 */
export async function openRequestOrder(tx: Tx, documentId: string, actorUserId: string): Promise<RequestOrder | null> {
  const doc = await tx.prescription.findUnique({
    where: { id: documentId },
    select: {
      id: true,
      kind: true,
      patientId: true,
      recipientId: true,
      orderId: true,
      medications: true,
      details: true,
      sentAt: true,
      createdAt: true,
      doctor: { select: { user: { select: { name: true, partner: { select: MEMBERSHIP } } } } },
    },
  });
  if (!doc || !(doc.kind in SECTION) || !doc.recipientId || doc.orderId) return null;
  const { slot, service, booked } = SECTION[doc.kind as SectionKind];

  // The patient saw the request in their app and booked it themselves: that
  // booking is this request's order, and a second would charge them twice.
  const theirs = await tx.order.findFirst({
    where: {
      patientId: doc.patientId,
      [slot]: doc.recipientId,
      serviceType: { in: [...booked] },
      status: { notIn: ["COMPLETED", "CANCELLED"] },
      createdAt: { gte: doc.sentAt ?? doc.createdAt },
      deletedAt: null,
      prescriptions: { none: {} },
      referrals: { none: {} },
    },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (theirs) {
    await tx.prescription.updateMany({ where: { id: doc.id, orderId: null }, data: { orderId: theirs.id } });
    return { id: theirs.id, opened: false };
  }

  const patient = await tx.user.findUnique({
    where: { id: doc.patientId },
    select: { name: true, phone: true, governorateId: true, area: true },
  });
  if (!patient) return null;
  const section = await tx.partner.findUnique({ where: { id: doc.recipientId }, select: MEMBERSHIP });
  const doctorName = doc.doctor.user.name;
  const complexId = complexOf(doc.doctor.user.partner);
  const now = new Date();

  const order = await tx.order.create({
    data: {
      patientId: doc.patientId,
      patientName: patient.name ?? "",
      patientPhone: patient.phone ?? "",
      governorateId: patient.governorateId,
      area: patient.area,
      serviceType: service,
      status: "ASSIGNED",
      // The complex's prices are for its own doctors sending to its own sections.
      source: complexId && complexId === complexOf(section) ? "COMPLEX" : "DIRECT",
      notes: `بطلب من ${doctorName ?? "الطبيب"}: ${summaryOf(readBody(doc.kind, doc.medications, doc.details))}`,
      [slot]: doc.recipientId,
      intake: { fromPrescriptionId: doc.id, doctorName },
      timeline: {
        create: TIMELINE_STEPS.filter((s) => s.step <= 3).map((s) => ({
          step: s.step,
          title: s.title,
          completedAt: now,
          completedBy: actorUserId,
        })),
      },
    },
    select: { id: true, orderNumber: true },
  });
  await tx.prescription.updateMany({ where: { id: doc.id, orderId: null }, data: { orderId: order.id } });
  await logAction(
    {
      userId: actorUserId,
      action: `فتح طلب ${order.orderNumber} من طلب الطبيب`,
      entityType: "order",
      entityId: order.id,
      subject: order.orderNumber,
    },
    tx
  );
  return { id: order.id, opened: true };
}

const MEMBERSHIP = {
  complex: { select: { id: true, deletedAt: true } },
  ownedComplex: { select: { id: true, deletedAt: true } },
} as const satisfies Prisma.PartnerSelect;
type Member = Prisma.PartnerGetPayload<{ select: typeof MEMBERSHIP }>;
const complexOf = (p: Member | null | undefined) => (liveComplex(p?.ownedComplex) ?? liveComplex(p?.complex))?.id ?? null;

/**
 * After the commit: the price, then the patient. Best effort — an order nobody
 * could price stays open and unpriced for the call centre, and the section's
 * work goes on.
 */
export async function announceRequestOrder(made: RequestOrder | null): Promise<void> {
  if (!made?.opened) return;
  await placeOrder(made.id, "بطلب من طبيبك");
}

/** Price an order just opened from a document, and tell the patient, amount included. */
export async function placeOrder(
  orderId: string,
  why: string
): Promise<{ totalAmount: number | null; pricingError: string | null }> {
  let totalAmount: number | null = null;
  let pricingError: string | null = null;
  try {
    totalAmount = Number((await priceOrder({ orderId })).quote.totalAmount);
  } catch (error) {
    pricingError = error instanceof Error ? error.message : "تعذّر تسعير الطلب";
  }
  await orderChanged(
    orderId,
    "PLACED",
    `${why} — ${totalAmount === null ? "لم يُحدَّد السعر بعد" : `المبلغ ${formatCurrency(totalAmount)}`}`
  );
  return { totalAmount, pricingError };
}

/* ------------------------------ taking it back ---------------------------- */

export type Withdrawal =
  | { ok: false; reason: string }
  /** `orderId` when an order was cancelled: pass it to `announceWithdrawal`. */
  | { ok: true; orderId: string | null };

/**
 * The document is being withdrawn: the order it made goes with it while nobody
 * has paid for it or started on it. Otherwise the whole withdrawal is refused —
 * a cancelled paper beside an order a nurse is on her way for is worse than
 * either.
 */
export async function withdrawOrderOf(
  tx: Tx,
  doc: { id: string; orderId: string | null },
  actorUserId: string,
  reason: string
): Promise<Withdrawal> {
  if (!doc.orderId) return { ok: true, orderId: null };
  await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${doc.orderId} FOR UPDATE`;
  const order = await tx.order.findUnique({
    where: { id: doc.orderId },
    select: { id: true, orderNumber: true, status: true, paymentStatus: true, intake: true },
  });
  if (!order || order.status === "CANCELLED" || !madeFrom(order.intake, doc.id)) return { ok: true, orderId: null };
  if (!withdrawable(order)) {
    return { ok: false, reason: `بدأ تنفيذ الطلب ${ref(order.orderNumber)} أو دُفع — تواصل مع مركز الاتصال لإلغائه` };
  }
  await tx.order.update({ where: { id: order.id }, data: { status: "CANCELLED" } });
  await logAction(
    {
      userId: actorUserId,
      action: `إلغاء الطلب ${order.orderNumber}`,
      entityType: "order",
      entityId: order.id,
      subject: order.orderNumber,
      details: { kind: "cancel", reason, previousStatus: order.status },
    },
    tx
  );
  return { ok: true, orderId: order.id };
}

/**
 * «استلمت» undone within its window: the order it opened goes too. Not once a
 * sample or a study was registered on it — that work would be left on a
 * cancelled order.
 */
export async function withdrawReceipt(tx: Tx, documentId: string, actorUserId: string): Promise<Withdrawal> {
  const doc = await tx.prescription.findUnique({ where: { id: documentId }, select: { id: true, orderId: true } });
  if (!doc) return { ok: true, orderId: null };
  const where = { prescriptionId: documentId, deletedAt: null };
  if ((await tx.labSample.count({ where })) + (await tx.radiologyRequest.count({ where })) > 0) {
    return { ok: false, reason: "سُجّل عمل على هذا الطلب (عينة أو فحص) — لا يمكن التراجع عن استلامه" };
  }
  const taken = await withdrawOrderOf(tx, doc, actorUserId, "تراجع القسم عن استلام الطلب");
  if (taken.ok) {
    // Unlinked, so «استلمت» pressed again opens a live one. A booking the
    // patient made stays theirs, and stays linked.
    await tx.prescription.updateMany({
      where: { id: documentId, order: { is: { status: "CANCELLED", intake: { path: ["fromPrescriptionId"], equals: documentId } } } },
      data: { orderId: null },
    });
  }
  return taken;
}

/** After the commit: the coupon back, the patient and whoever held it told. */
export async function announceWithdrawal(orderId: string | null, reason: string): Promise<void> {
  if (!orderId) return;
  await releaseCouponOnCancel(orderId);
  await orderChanged(orderId, "CANCELLED", reason);
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      orderNumber: true,
      patientName: true,
      assignedNurse: { select: { userId: true } },
      assignedDriver: { select: { userId: true } },
    },
  });
  if (!order) return;
  // The section holding the document hears it from the document's own notice.
  const holders = [order.assignedNurse, order.assignedDriver].flatMap((p) => (p ? [p.userId] : []));
  await notifyProviders(holders, "أُلغي طلب كان مسنداً إليك", `${order.patientName} — ${ref(order.orderNumber)}`);
}

/* --------------------------- to another section --------------------------- */

/** Which column of a document names the section holding it. */
const HOLDS = { LAB: "recipientId", RADIOLOGY: "recipientId", PHARMACY: "pharmacyId" } as const;
export type HoldingRole = keyof typeof HOLDS;
export const holdsDocuments = (role: string): role is HoldingRole => role in HOLDS;

/**
 * The call centre gives an order to another section: the paper it carries goes
 * with it. The order moved alone, so the new lab had an order with nothing
 * written on it while the first still had the request to fill.
 *
 * Inside the assignment's transaction, order row locked. A sentence when the
 * section has already worked on it — nothing has been written then.
 */
export async function moveDocuments(
  tx: Tx,
  p: { orderId: string; role: HoldingRole; from: string | null; to: { id: string; name: string }; actorUserId: string }
): Promise<string | null> {
  const column = HOLDS[p.role];
  const docs = await tx.prescription.findMany({
    where: { orderId: p.orderId, kind: p.role, deletedAt: null, status: { notIn: ["draft", "cancelled"] }, [column]: p.from },
    select: {
      id: true,
      status: true,
      expiresAt: true,
      order: { select: { intake: true, paymentStatus: true } },
      doctor: { select: { user: { select: { partner: { select: MEMBERSHIP } } } } },
    },
  });

  if (p.from) {
    // A referral belongs to the member who wrote it, and pays them a share.
    if (await tx.complexReferral.count({ where: { orderId: p.orderId, toPartnerId: p.from } })) {
      return "هذا الطلب من إحالة داخل مجمع — يغيّر قسمَها الطبيب المُحيل";
    }
    const where = { deletedAt: null, OR: [{ orderId: p.orderId }, { prescriptionId: { in: docs.map((d) => d.id) } }] };
    if (p.role === "LAB" && (await tx.labSample.count({ where }))) {
      return "سُجّلت عينة على هذا الطلب في مختبره الحالي — لا يمكن نقله إلى مختبر آخر";
    }
    if (p.role === "RADIOLOGY" && (await tx.radiologyRequest.count({ where }))) {
      return "سُجّل فحص على هذا الطلب في مركزه الحالي — لا يمكن نقله إلى مركز آخر";
    }
    if (p.role === "PHARMACY" && docs.some((d) => d.status !== "new")) {
      return "بدأت الصيدلية الحالية تجهيز وصفة هذا الطلب — لا يمكن نقله إلى صيدلية أخرى";
    }
  }
  if (docs.length === 0) return null;
  // As «توجيه» refuses it: the next section could only turn it down again.
  if (docs.some((d) => paperLapsed({ expiresAt: d.expiresAt, pharmacy: p.role === "PHARMACY", received: false }))) {
    return p.role === "PHARMACY"
      ? "انتهت صلاحية الوصفة — يلزم إصدار وصفة جديدة"
      : "انتهت صلاحية طلب الطبيب — يلزم إصدار طلب جديد";
  }

  const target = await tx.partner.findUnique({ where: { id: p.to.id }, select: MEMBERSHIP });
  for (const doc of docs) {
    const n = await tx.prescription.updateMany({
      where: { id: doc.id, status: doc.status, [column]: p.from },
      // New again: the next section presses «استلمت» for itself. Placed by the
      // call centre, so a refusal comes back to the call centre.
      data: { [column]: p.to.id, status: "new", routeVia: "CALL_CENTRE", routedAt: new Date(), routedById: p.actorUserId },
    });
    if (n.count === 0) return "تغيّر طلب الطبيب المرتبط للتو — حدّث الصفحة";
    if (p.from) {
      await tx.incomingWork.deleteMany({
        where: { partnerId: p.from, sourceType: "prescription", sourceId: doc.id, rejectedAt: null },
      });
    }
    // The complex's prices are for its own sections; the new one may not be.
    if (p.role !== "PHARMACY" && madeFrom(doc.order?.intake, doc.id) && doc.order?.paymentStatus !== "PAID") {
      const complexId = complexOf(doc.doctor.user.partner);
      await tx.order.update({
        where: { id: p.orderId },
        data: { source: complexId && complexId === complexOf(target) ? "COMPLEX" : "DIRECT" },
      });
    }
    await logAction(
      {
        userId: p.actorUserId,
        action: `نقل طلب طبيب إلى ${p.to.name} مع الطلب المرتبط به`,
        entityType: "prescription",
        entityId: doc.id,
        subject: `#${doc.id.slice(-8)}`,
      },
      tx
    );
  }
  return null;
}

/**
 * A section refused the document of a live order: the order leaves it too, and
 * waits for the call centre to choose another. Its id when it did.
 */
export async function releaseOrderOf(
  tx: Tx,
  doc: { kind: string; orderId: string | null },
  partnerId: string
): Promise<string | null> {
  if (!doc.orderId || !(doc.kind in SECTION)) return null;
  const { slot } = SECTION[doc.kind as SectionKind];
  const n = await tx.order.updateMany({
    where: { id: doc.orderId, [slot]: partnerId, status: { in: ["NEW", "ACCEPTED", "ASSIGNED", "DELAYED"] } },
    data: { [slot]: null },
  });
  if (n.count === 0) return null;
  await backToDispatch(tx, doc.orderId);
  return doc.orderId;
}

/** Nobody holds it any more: «تم تعيين منفذ الخدمة» is no longer true of it. */
export async function backToDispatch(tx: Tx, orderId: string) {
  const free = Object.fromEntries(PROVIDER_SLOTS_IN_PRECEDENCE.map((s) => [s, null]));
  const n = await tx.order.updateMany({ where: { id: orderId, status: "ASSIGNED", ...free }, data: { status: "ACCEPTED" } });
  if (n.count > 0) await tx.orderTimeline.deleteMany({ where: { orderId, step: { gte: 3 } } });
}

/** After the commit: the employee whose order it is hears who refused, and why. */
export async function announceRefusal(orderId: string, partnerId: string, reason: string, lapsed = false) {
  const [order, partner] = await Promise.all([
    prisma.order.findUnique({ where: { id: orderId }, select: { operationsEmployeeId: true, orderNumber: true, patientName: true } }),
    prisma.partner.findUnique({ where: { id: partnerId }, select: { name: true } }),
  ]);
  if (!order?.operationsEmployeeId) return;
  await notifyProviders(
    [order.operationsEmployeeId],
    lapsed ? "رُفض الطلب — انتهت صلاحية وصفته" : "رفض المنفّذ الطلب — عيّن غيره",
    `${partner?.name ?? "القسم"}: ${reason} — ${order.patientName} — ${ref(order.orderNumber)}`
  );
}

/**
 * The call centre stopped the order a doctor's request opened. The section
 * kept the request, linked to a cancelled order: it could go on working on it
 * and nobody would ever be billed. It comes back to «طلبات الأطباء», to be
 * placed again — which opens a new order — or closed there. So does an «أخرى»
 * request made into a service order. Work already done stays where it is.
 */
export async function returnDocuments(tx: Tx, orderId: string) {
  const docs = await tx.prescription.findMany({
    where: { orderId, kind: { in: [...Object.keys(SECTION), "OTHER"] }, status: { notIn: ["draft", "cancelled"] }, deletedAt: null },
    select: { id: true, recipientId: true, order: { select: { intake: true } } },
  });
  for (const doc of docs.filter((d) => madeFrom(d.order?.intake, d.id))) {
    const where = { deletedAt: null, OR: [{ orderId }, { prescriptionId: doc.id }] };
    if ((await tx.labSample.count({ where })) + (await tx.radiologyRequest.count({ where })) > 0) continue;
    await tx.prescription.update({
      where: { id: doc.id },
      data: { orderId: null, recipientId: null, status: "new", routeVia: "CALL_CENTRE", routedAt: null, routedById: null },
    });
    if (doc.recipientId) {
      await tx.incomingWork.deleteMany({
        where: { partnerId: doc.recipientId, sourceType: "prescription", sourceId: doc.id, rejectedAt: null },
      });
    }
  }
}
