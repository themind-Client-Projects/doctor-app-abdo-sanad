"use client";

import { Pill, type PillTone } from "@/components/data/crud-kit";
import { PRESENCE, type PresenceKey } from "@/components/operations/presence";
import { CHANNEL_LABELS, ORDER_PRIORITY_LABELS, ORDER_STATUS_LABELS, PAYMENT_STATUS_LABELS, labelOf } from "@/lib/labels";
import type { ServiceTypeKey } from "@/lib/labels";

/** An order as `/api/orders` gives it to the call centre (`describeOrders`). */

type Party = { id: string; name: string; phone: string } | null;

export type BoardOrder = {
  id: string;
  orderNumber: string;
  patientId: string;
  patientName: string;
  patientPhone: string;
  serviceType: ServiceTypeKey;
  status: string;
  priority: string;
  source: string;
  governorateId: string | null;
  governorate: { id: string; name: string } | null;
  area: string | null;
  address: string | null;
  /** Prisma `Decimal` — arrives over JSON as a string, never a number. */
  totalAmount: number | string | null;
  paymentMethod: string;
  paymentStatus: string;
  notes: string | null;
  intake: unknown;
  createdAt: string;
  destinationGovernorateId: string | null;
  destinationArea: string | null;
  destinationLandmark: string | null;
  tripType: string | null;
  companionServices: string | null;
  assignedDoctor: Party;
  assignedLab: Party;
  assignedPharmacy: Party;
  assignedRadiology: Party;
  assignedNurse: Party;
  assignedDriver: Party;
  appointment: { id: string; date: string; time: string; status: string; type: string } | null;
  owner: { id: string; name: string | null; presence: PresenceKey } | null;
  refusal: { by: string; reason: string | null; at: string } | null;
  hold: { reason: string | null; at: string } | null;
  visit: "closed" | "missed" | "passed" | null;
};

export const PARTIES = [
  { key: "assignedDoctor", label: "الطبيب" },
  { key: "assignedNurse", label: "الممرض" },
  { key: "assignedDriver", label: "السائق" },
  { key: "assignedLab", label: "المختبر" },
  { key: "assignedRadiology", label: "مركز الأشعة" },
  { key: "assignedPharmacy", label: "الصيدلية" },
] as const;

export const providersOf = (o: BoardOrder) =>
  PARTIES.flatMap(({ key, label }) => (o[key] ? [{ label, ...o[key] }] : []));

/** Led by a left-to-right mark: in an Arabic sentence the # jumped to the other end. */
export const shortNo = (o: { orderNumber: string }) => `\u200e#${o.orderNumber.slice(-8)}`;

export const placeOf = (o: Pick<BoardOrder, "governorate" | "area" | "address">) =>
  [o.governorate?.name, o.area, o.address].filter(Boolean).join(" - ");

const STATUS_TONE: Record<string, PillTone> = {
  NEW: "info",
  DELAYED: "danger",
  COMPLETED: "positive",
  CANCELLED: "neutral",
  ACCEPTED: "warning",
};

export function OrderStatusPill({ status }: { status: string }) {
  return <Pill tone={STATUS_TONE[status] ?? "info"}>{labelOf(ORDER_STATUS_LABELS, status)}</Pill>;
}

export function PriorityPill({ priority }: { priority: string }) {
  return (
    <Pill tone={priority === "CRITICAL" ? "danger" : priority === "URGENT" ? "warning" : "neutral"}>
      {labelOf(ORDER_PRIORITY_LABELS, priority)}
    </Pill>
  );
}

/** Paid, waiting, failed or given back — «غير مدفوع» was printed for the last three. */
export function PaymentPill({ status }: { status: string }) {
  const tone: PillTone = status === "PAID" ? "positive" : status === "FAILED" ? "danger" : status === "REFUNDED" ? "neutral" : "warning";
  return <Pill tone={tone}>{labelOf(PAYMENT_STATUS_LABELS, status)}</Pill>;
}

/** What needs the employee's eye on this order, in one word each. */
export function OrderFlags({ order }: { order: BoardOrder }) {
  return (
    <>
      {order.source !== "DIRECT" ? <Pill tone="neutral">{labelOf(CHANNEL_LABELS, order.source)}</Pill> : null}
      {order.refusal ? <Pill tone="danger">رفضه {order.refusal.by}</Pill> : null}
      {order.visit === "closed" ? (
        <Pill tone="positive">{order.status === "DELAYED" ? "انتهت الزيارة" : "انتهت الزيارة — جاهز للإكمال"}</Pill>
      ) : null}
      {order.visit === "missed" ? <Pill tone="danger">لم يحضر المريض</Pill> : null}
      {order.visit === "passed" ? <Pill tone="warning">مضى وقت الموعد</Pill> : null}
    </>
  );
}

export function PresenceDot({ presence }: { presence: PresenceKey }) {
  const { dot, label } = PRESENCE[presence];
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} aria-hidden />
      {label}
    </span>
  );
}
