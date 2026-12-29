import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { refundOrderToWallet } from "@/server/services/patient-wallet";
import { releaseCouponOnCancel } from "@/server/services/orders";
import { appointmentChanged, orderChanged } from "@/server/services/patient-notices";
import { logAction } from "@/server/services/audit";
import { tellDoctor } from "@/server/services/appointment-notices";
import { tellPatientCancelled } from "@/server/services/order-dispatch";
import { returnDocuments } from "@/server/services/request-orders";
import { lockWork } from "@/server/services/incoming-stamps";
import { sectionStarted } from "@/server/services/section-started";
import { slotInstant } from "@/lib/doctor-slots";
import { PATIENT_MAY_CANCEL } from "@/lib/order-slots";
import type { Identity } from "@/lib/api-auth";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/v1/me/bookings/[id]/cancel — إلغاء الحجز.
 *
 * One endpoint for both kinds, because "cancel my booking" is one action to
 * the person doing it. The alternative was the screen choosing between
 * `PATCH /appointments/[id]` and an order route with different verbs, different
 * role rules and different status vocabularies — three chances to cancel the
 * wrong thing.
 *
 * Ownership is checked against `identity.userId` on the row itself, never on a
 * value from the client. This is the shape of route where "authenticated" gets
 * mistaken for "authorised".
 */
export const POST = withAuth<Ctx>({}, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  // An appointment and an order can never share an id, so trying both is
  // unambiguous — and it keeps the client from having to know which it holds.
  const appointment = await prisma.appointment.findUnique({
    where: { id },
    select: { id: true, patientId: true, status: true, date: true, time: true, orderId: true },
  });

  if (appointment) {
    if (appointment.patientId !== identity.userId) {
      return fail(ErrorCode.FORBIDDEN, 403, "ليس لديك صلاحية", { requestId });
    }
    if (appointment.status === "cancelled") {
      return ok({ id, status: "cancelled" }, { requestId });
    }
    // A visit that already happened cannot be un-happened; the record of it is
    // what the medical file and any settlement are built on.
    if (appointment.status === "completed") {
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "لا يمكن إلغاء موعد مكتمل", {
        requestId,
      });
    }

    const at = slotInstant(appointment.date, appointment.time) ?? appointment.date;
    if (at.getTime() <= Date.now()) {
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "انتهى وقت هذا الموعد — لا يمكن إلغاؤه", { requestId });
    }
    // An online consultation's money is on its order: cancelling the
    // appointment alone kept the fee.
    if (appointment.orderId) return cancelOrder(appointment.orderId, identity, requestId, id);

    const updated = await prisma.appointment.update({
      where: { id },
      data: { status: "cancelled" },
      select: { id: true, status: true },
    });
    await appointmentChanged(id, "CANCELLED");
    await tellDoctor(id, "CANCELLED");
    return ok(updated, { requestId });
  }

  return cancelOrder(id, identity, requestId, id);
});

/** `shownId` is the card the patient pressed: the appointment's, or the order's. */
async function cancelOrder(id: string, identity: Identity, requestId: string | undefined, shownId: string) {
  const order = await prisma.order.findUnique({
    where: { id },
    select: {
      id: true, orderNumber: true, patientId: true, status: true, paymentStatus: true,
      assignedLabId: true, assignedRadiologyId: true, assignedPharmacyId: true,
    },
  });
  if (!order) return fail(ErrorCode.NOT_FOUND, 404, "الحجز غير موجود", { requestId });
  if (order.patientId !== identity.userId) {
    return fail(ErrorCode.FORBIDDEN, 403, "ليس لديك صلاحية", { requestId });
  }
  if (order.status === "CANCELLED") return ok({ id: shownId, status: "CANCELLED" }, { requestId });

  // Once someone is on their way — or has arrived, or has started — cancelling
  // from the app would strand a provider mid-job. Those need the call centre,
  // which can also settle what is owed for the trip already made.
  //
  // An allow-list, not a deny-list: DELAYED is also how a job IN_PROGRESS is
  // paused, and the deny-list let a patient cancel — and be refunded in full
  // for — work already under way.
  const underWay = () =>
    fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "بدأ تنفيذ الطلب — تواصل مع خدمة العملاء للإلغاء", { requestId });
  if (!(PATIENT_MAY_CANCEL as readonly string[]).includes(order.status)) return underWay();

  // Recorded in the ActivityLog, NOT the timeline: `OrderTimeline.step` is an
  // Int in the fixed 11-step lifecycle with @@unique([orderId, step]), so a
  // cancellation has no number to take — inventing one would either collide or
  // claim a stage the order never reached.
  // Conditional on the status just checked: had the provider moved the order
  // on (or completed it) in between, an unconditional write turned a
  // delivered service into a cancelled, refunded one.
  const claimed = await prisma.$transaction(async (tx) => {
    // A section's work leaves the status alone, so it is asked about by itself —
    // with its first press and a new sample both held off until this is decided.
    for (const section of [order.assignedLabId, order.assignedRadiologyId, order.assignedPharmacyId]) {
      if (section) await lockWork(tx, section, "order", id);
    }
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} FOR UPDATE`;
    if ((await sectionStarted([id], tx)).has(id)) return "started";
    const n = await tx.order.updateMany({
      where: { id, status: order.status },
      data: { status: "CANCELLED" },
    });
    if (n.count === 0) return "changed";
    // A doctor's request that opened this order goes back to be placed again,
    // as it does when the call centre cancels: the section went on working on
    // it, billed to a cancelled order.
    await returnDocuments(tx, id);
    await logAction(
      {
        userId: identity.userId,
        action: "ألغى المريض الحجز من التطبيق",
        entityType: "order",
        entityId: id,
        subject: order.orderNumber,
      },
      tx
    );
    return "cancelled";
  });
  if (claimed === "started") return underWay();
  if (claimed === "changed") {
    return fail(ErrorCode.INVALID_STATE_TRANSITION, 409, "تغيّرت حالة الحجز للتو — حدّث الصفحة", { requestId });
  }
  const updated = { id: shownId, status: "CANCELLED" as const };

  // Give the fee back. `payOrderFromWallet` charges the wallet as soon as the
  // order is priced, and cancelling never reversed it — so a patient who
  // cancelled before anyone set out was still charged in full, with a DEBIT in
  // their statement and no matching CREDIT.
  //
  // Outside the transaction above and deliberately non-fatal: the booking is
  // cancelled either way, and the refund is idempotent, so a retry cannot pay
  // it back twice.
  await releaseCouponOnCancel(id);
  const refund = await refundOrderToWallet({ orderId: id });

  await orderChanged(id, "CANCELLED");
  // The doctor was keeping that hour for this call.
  const visit = await prisma.appointment.findFirst({ where: { orderId: id }, select: { id: true } });
  if (visit) await tellDoctor(visit.id, "CANCELLED");
  // And so was whoever else held the job: a nurse who had said «موافق» saw it
  // vanish from her list with no word.
  await tellPatientCancelled(id, { doctorTold: visit !== null });

  return ok({ ...updated, refund }, { requestId });
}
