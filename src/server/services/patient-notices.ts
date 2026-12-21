import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SERVICE_TYPE_LABELS } from "@/lib/labels";
import { baghdadDayKey } from "@/lib/time";

/**
 * «الإشعارات» — the feed of what happened to the patient's own records.
 *
 * Nothing wrote to it when an order moved or a doctor cancelled: the only
 * notices the app raised by itself were a membership and a prescription, and
 * the rest of what patients saw was seeded. Every writer of an order's status
 * calls `orderChanged` now.
 *
 * In-app rows only. Never fails its caller — the thing it reports has already
 * happened, and an unsent notice must not undo it.
 */

export type OrderEvent =
  | "PLACED"
  | "ACCEPTED"
  | "ASSIGNED"
  | "IN_TRANSIT"
  | "ARRIVED"
  | "STARTED"
  | "DELAYED"
  | "COMPLETED"
  | "CANCELLED";

const ORDER_TITLES: Record<OrderEvent, string> = {
  PLACED: "تم تسجيل طلبك",
  ACCEPTED: "تم قبول طلبك",
  ASSIGNED: "تم تعيين مقدم الخدمة لطلبك",
  IN_TRANSIT: "مقدم الخدمة في الطريق إليك",
  ARRIVED: "وصل مقدم الخدمة",
  STARTED: "بدأ تنفيذ طلبك",
  DELAYED: "عُلِّق طلبك مؤقتاً",
  COMPLETED: "اكتمل طلبك",
  CANCELLED: "أُلغي طلبك",
};

async function quietly(what: string, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    console.error(`[patient-notices] ${what}`, error instanceof Error ? error.message : error);
  }
}

export async function notifyPatient(
  userId: string,
  notice: { title: string; body: string; type: "order_update" | "appointment" | "result_ready" | "wallet" },
  tx: Prisma.TransactionClient = prisma
) {
  const { id } = await tx.notification.create({ data: { userId, ...notice }, select: { id: true } });
  noticeCreated.listener?.(id);
}

/**
 * Told the id of every notice written here. The tests run against real rows and
 * use it to remove exactly what they caused; nothing else listens.
 */
export const noticeCreated: { listener: ((id: string) => void) | null } = { listener: null };

/**
 * An order moved. Tells the patient, keeps the appointment it paid for in step,
 * and on a cancellation gives back the membership use it spent.
 */
export async function orderChanged(orderId: string, event: OrderEvent, detail?: string | null) {
  await quietly(`order ${event}`, async () => {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { patientId: true, orderNumber: true, serviceType: true },
    });
    if (!order) return;

    if (event === "CANCELLED") {
      // A cancelled order must let go of the doctor's time.
      await prisma.appointment.updateMany({
        where: { orderId, status: "scheduled" },
        data: { status: "cancelled" },
      });
      await releaseEntitlement({ orderId });
    }
    if (event === "COMPLETED") {
      await prisma.appointment.updateMany({
        where: { orderId, status: "scheduled" },
        data: { status: "completed" },
      });
    }

    await notifyPatient(order.patientId, {
      title: ORDER_TITLES[event],
      body: [
        SERVICE_TYPE_LABELS[order.serviceType] ?? order.serviceType,
        `#${order.orderNumber.slice(-8)}`,
        detail,
      ]
        .filter(Boolean)
        .join(" — "),
      type: "order_update",
    });
  });
}

export type AppointmentEvent = "BOOKED" | "MOVED" | "CANCELLED" | "COMPLETED";

const APPOINTMENT_TITLES: Record<AppointmentEvent, string> = {
  BOOKED: "تم حجز موعدك",
  MOVED: "تغيّر موعدك",
  CANCELLED: "أُلغي موعدك",
  COMPLETED: "اكتملت زيارتك",
};

/** A doctor's visit was booked, moved, cancelled or finished. */
export async function appointmentChanged(id: string, event: AppointmentEvent, detail?: string | null) {
  await quietly(`appointment ${event}`, async () => {
    const a = await prisma.appointment.findUnique({
      where: { id },
      select: {
        patientId: true,
        date: true,
        time: true,
        doctor: { select: { user: { select: { name: true } } } },
      },
    });
    if (!a) return;
    if (event === "CANCELLED") await releaseEntitlement({ appointmentId: id });
    await notifyPatient(a.patientId, {
      title: APPOINTMENT_TITLES[event],
      body: [a.doctor.user.name, `${baghdadDayKey(a.date)} ${a.time}`, detail].filter(Boolean).join(" — "),
      type: "appointment",
    });
  });
}

/** A lab or radiology result moved, on the order it belongs to. */
export async function resultNotice(orderId: string, title: string, what: string) {
  await quietly("result", async () => {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { patientId: true, orderNumber: true },
    });
    if (!order) return;
    await notifyPatient(order.patientId, {
      title,
      body: `${what} — طلب #${order.orderNumber.slice(-8)}`,
      type: "result_ready",
    });
  });
}

/**
 * Give back the membership use a cancelled booking spent. The booking's own
 * column is cleared under its condition first, so cancelling twice returns one.
 */
export async function releaseEntitlement(of: { orderId?: string; appointmentId?: string }) {
  await prisma.$transaction(async (tx) => {
    const row = of.orderId
      ? await tx.order.findUnique({ where: { id: of.orderId }, select: { id: true, entitlementId: true } })
      : await tx.appointment.findUnique({ where: { id: of.appointmentId! }, select: { id: true, entitlementId: true } });
    if (!row?.entitlementId) return;
    const where = { id: row.id, entitlementId: row.entitlementId };
    const cleared = of.orderId
      ? await tx.order.updateMany({ where, data: { entitlementId: null } })
      : await tx.appointment.updateMany({ where, data: { entitlementId: null } });
    if (cleared.count === 0) return;
    await tx.membershipEntitlement.updateMany({
      where: { id: row.entitlementId, used: { gt: 0 } },
      data: { used: { decrement: 1 } },
    });
  });
}
