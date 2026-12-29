import type { Prisma } from "@prisma/client";
import { isForward, stageFromSource, type IncomingSource, type IncomingStage } from "@/server/services/incoming-rules";

type Tx = Prisma.TransactionClient;
/** Whose press it was, and when. */
type Press = { partnerId: string; userId: string; now: Date };

/** Where each press leaves its time and its hand on an `IncomingWork` row. */
export const STAMP = {
  received: { at: "receivedAt", by: "receivedById" },
  prepared: { at: "preparedAt", by: "preparedById" },
  sent: { at: "sentAt", by: "sentById" },
} as const;

const isPressed = (stage: IncomingStage | null): stage is keyof typeof STAMP => stage !== null && stage in STAMP;

/**
 * One hand at a time on a piece of a section's work, to the end of the
 * transaction. The table has no unique key, so two first presses together, from
 * one screen or two, each wrote a row.
 */
export async function lockWork(tx: Tx, partnerId: string, sourceType: IncomingSource, sourceId: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`${partnerId}:${sourceType}:${sourceId}`}))::text`;
}

/**
 * Record a step a section took on another of its screens.
 *
 * «الوصفات», «الإحالات», «العينات» and «طلبات الأشعة» move the same work as
 * «الطلبات الواردة». They moved its status and not its time, so the table said
 * «قيد التجهيز» with «—» under «استلمت» — and #10 asks for the time of every
 * press.
 *
 * Call it after the source row is updated, inside the same transaction: that
 * row's lock is what keeps a press on the table from writing a second row.
 */
export async function stampStep(tx: Tx, sourceType: IncomingSource, sourceId: string, status: string, press: Press) {
  const stage = stageFromSource(sourceType, status);
  if (!isPressed(stage)) return;
  await stamp(tx, sourceType, sourceId, stage, press);
}

/**
 * «استلمت» on an order, taken by registering its sample or study. An order's
 * status never says so: its ladder is the nurse's and the call centre's.
 */
export async function stampReceived(tx: Tx, orderId: string, press: Press) {
  await stamp(tx, "order", orderId, "received", press);
}

/**
 * The same for a pharmacy's prescription. One that came inside an order the
 * pharmacy holds is part of that order's line, and the line stands where the
 * slowest of its prescriptions does.
 */
export async function stampDispensing(tx: Tx, rx: { id: string; orderId: string | null; status: string }, press: Press) {
  const order = rx.orderId
    ? await tx.order.findFirst({
        where: { id: rx.orderId, assignedPharmacyId: press.partnerId, deletedAt: null, status: { not: "CANCELLED" } },
        select: {
          id: true,
          prescriptions: { where: { pharmacyId: press.partnerId, deletedAt: null }, select: { status: true } },
        },
      })
    : null;
  if (!order) return stampStep(tx, "prescription", rx.id, rx.status, press);

  const stage = stageFromSource("prescription", rx.status);
  if (!isPressed(stage)) return;
  if (order.prescriptions.some((p) => isForward(stageFromSource("prescription", p.status), stage))) return;
  await stamp(tx, "order", order.id, stage, press);
}

async function stamp(tx: Tx, sourceType: IncomingSource, sourceId: string, stage: keyof typeof STAMP, press: Press) {
  const { at, by } = STAMP[stage];
  const work = { partnerId: press.partnerId, sourceType, sourceId };
  const pressed = { [at]: press.now, [by]: press.userId };
  const open = await tx.incomingWork.findFirst({
    where: { ...work, rejectedAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (open) await tx.incomingWork.updateMany({ where: { id: open.id, [at]: null }, data: pressed });
  else await tx.incomingWork.create({ data: { ...work, ...pressed } });
}
