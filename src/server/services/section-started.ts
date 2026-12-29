import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { LAB_SENT, RADIOLOGY_SENT } from "@/lib/clinical-stages";
import { INCOMING_STAGES, stageFromStamps } from "@/server/services/incoming-rules";

/**
 * Has the lab, the centre or the pharmacy holding an order begun on it?
 *
 * A section's work does not move the order's own status: an order whose result
 * the patient was already reading still said «بانتظار القبول» on their card, and
 * could be cancelled for nothing.
 *
 * Only the SECTION's hand counts. A nurse's or a driver's «موافق» is written on
 * the same `IncomingWork` table, and does not stop the patient.
 */

/** What the patient reads, for each order a section has begun on. An order
 *  missing from the map has not been started. */
export async function sectionStarted(
  orderIds: string[],
  db: Prisma.TransactionClient = prisma
): Promise<Map<string, string>> {
  if (orderIds.length === 0) return new Map();
  const orders = await db.order.findMany({
    where: { id: { in: orderIds } },
    select: {
      id: true,
      serviceType: true,
      assignedLabId: true,
      assignedRadiologyId: true,
      assignedPharmacyId: true,
      labSamples: { where: { deletedAt: null }, select: { status: true } },
      radiologyRequests: { where: { deletedAt: null }, select: { status: true } },
      prescriptions: { where: { deletedAt: null }, select: { status: true, pharmacyId: true, recipientId: true } },
      referrals: { select: { status: true, toPartnerId: true } },
    },
  });
  const work = await db.incomingWork.findMany({
    where: { sourceType: "order", sourceId: { in: orderIds }, rejectedAt: null },
    select: { partnerId: true, sourceId: true, receivedAt: true, preparedAt: true, sentAt: true, rejectedAt: true },
  });

  const started = new Map<string, string>();
  for (const order of orders) {
    /** How far this section's own presses, or its papers, have gone. */
    const reached = (partnerId: string | null) => {
      if (!partnerId) return 0;
      const presses = work
        .filter((w) => w.sourceId === order.id && w.partnerId === partnerId)
        .map((w) => INCOMING_STAGES.indexOf(stageFromStamps(w)));
      const papers = [
        ...order.prescriptions
          .filter((p) => p.pharmacyId === partnerId || p.recipientId === partnerId)
          .map((p) => (p.status === "delivered" ? SENT : p.status === "ready" ? PREPARED : 0)),
        ...order.referrals
          .filter((r) => r.toPartnerId === partnerId)
          .map((r) => (r.status === "completed" ? SENT : r.status === "in_progress" ? PREPARED : 0)),
      ];
      return Math.max(0, ...presses, ...papers);
    };

    const { labSamples: samples, radiologyRequests: studies } = order;
    const lab = reached(order.assignedLabId);
    const centre = reached(order.assignedRadiologyId);
    const pharmacy = reached(order.assignedPharmacyId);

    if (samples.length > 0 && samples.every((s) => LAB_SENT.includes(s.status))) {
      // The figures open to the patient only when they were sent to them.
      const theirs = samples.some((s) => s.status === "sent_to_patient");
      started.set(order.id, theirs ? RESULT_HERE : "أُرسلت النتيجة إلى طبيبك");
    } else if (studies.length > 0 && studies.every((r) => RADIOLOGY_SENT.includes(r.status))) {
      started.set(order.id, RESULT_HERE);
    } else if (samples.length > 0 || lab > 0) {
      started.set(order.id, lab === SENT ? "أنهى المختبر عمله" : "قيد العمل لدى المختبر");
    } else if (studies.length > 0 || centre > 0) {
      started.set(order.id, centre === SENT ? "أنهى مركز الأشعة عمله" : "قيد العمل لدى مركز الأشعة");
    } else if (pharmacy === SENT) {
      started.set(order.id, order.serviceType === "MEDICINE_DELIVERY" ? "خرجت أدويتك من الصيدلية" : "سُلّمت أدويتك");
    } else if (pharmacy > 0) {
      started.set(order.id, pharmacy === PREPARED ? "أدويتك جاهزة لدى الصيدلية" : "قيد التجهيز لدى الصيدلية");
    }
  }
  return started;
}

const RESULT_HERE = "وصلت النتيجة";
const PREPARED = INCOMING_STAGES.indexOf("prepared");
const SENT = INCOMING_STAGES.indexOf("sent");
