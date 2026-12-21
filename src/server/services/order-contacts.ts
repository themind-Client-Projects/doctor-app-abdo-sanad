import { prisma } from "@/lib/prisma";
import { CALL_RECEIVER_LABELS as CONTACT_LABELS } from "@/lib/labels";
import { publicPhone } from "@/lib/phone";

/** Who can be called about an order (req L425-429) — and the consultation's
 *  doctor, who was left out of it. */
export { CONTACT_LABELS };
export type ContactType = keyof typeof CONTACT_LABELS;

export type OrderContact = {
  /** `User.id` — this is what a call log's `receiverId` must be. */
  userId: string;
  name: string;
  /** As a phone dials it: `+964…`. */
  phone: string;
  type: ContactType;
  label: string;
};

const PARTY = { select: { userId: true, name: true, phone: true } } as const;

export async function orderContacts(orderId: string): Promise<OrderContact[] | null> {
  const order = await prisma.order.findFirst({
    where: { id: orderId, deletedAt: null },
    select: {
      patientId: true,
      patientName: true,
      patientPhone: true,
      assignedDoctor: PARTY,
      assignedNurse: PARTY,
      assignedDriver: PARTY,
      assignedLab: PARTY,
      assignedPharmacy: PARTY,
      assignedRadiology: PARTY,
    },
  });
  if (!order) return null;
  const slots = [
    ["DOCTOR", order.assignedDoctor],
    ["NURSE", order.assignedNurse],
    ["DRIVER", order.assignedDriver],
    ["LAB", order.assignedLab],
    ["PHARMACY", order.assignedPharmacy],
    ["RADIOLOGY", order.assignedRadiology],
  ] as const;
  return [
    {
      userId: order.patientId,
      name: order.patientName,
      phone: publicPhone(order.patientPhone),
      type: "PATIENT",
      label: CONTACT_LABELS.PATIENT,
    },
    // Only slots actually dispatched — an unassigned lab has no one to ring.
    ...slots.flatMap(([type, p]): OrderContact[] =>
      p ? [{ userId: p.userId, name: p.name, phone: publicPhone(p.phone), type, label: CONTACT_LABELS[type] }] : []
    ),
  ];
}
