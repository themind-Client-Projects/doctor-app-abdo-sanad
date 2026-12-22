import { Pill } from "@/components/data/crud-kit";
import {
  LAB_SAMPLE_STATUS_LABELS,
  ORDER_STATUS_LABELS,
  PRESCRIPTION_STATUS_LABELS,
  RADIOLOGY_STATUS_LABELS,
  labelOf,
} from "@/lib/labels";
import type { UserRole } from "@/types/dashboard";

/**
 * The status of a row on the home page, in the words of the screen that owns it.
 *
 * One flat map cannot serve six record kinds: `new`, `cancelled`, `completed`
 * and `no_show` were in it nowhere and printed in English, and `scheduled` is a
 * booked visit to a doctor and «الموعد» to a radiology centre.
 */
const APPOINTMENT = { scheduled: "مجدول", completed: "مكتمل", cancelled: "ملغى", no_show: "لم يحضر" };
const FIELD = { ...ORDER_STATUS_LABELS, AWAITING_YES: "بانتظار موافقتك" };

const LABELS: Partial<Record<UserRole, Record<string, string>>> = {
  DOCTOR: APPOINTMENT,
  LAB: LAB_SAMPLE_STATUS_LABELS,
  PHARMACY: PRESCRIPTION_STATUS_LABELS,
  RADIOLOGY: RADIOLOGY_STATUS_LABELS,
  NURSE: FIELD,
  DRIVER: FIELD,
};

const TONES: Record<string, "positive" | "warning" | "danger" | "info" | "neutral"> = {
  AWAITING_YES: "warning",
  DELAYED: "warning",
  CANCELLED: "danger",
  cancelled: "danger",
  returned: "danger",
  no_show: "danger",
  COMPLETED: "positive",
  completed: "positive",
  delivered: "positive",
  ready: "positive",
  report_ready: "positive",
};

export function WorkStatus({ role, status }: { role: UserRole; status: string }) {
  return <Pill tone={TONES[status] ?? "info"}>{labelOf(LABELS[role] ?? ORDER_STATUS_LABELS, status)}</Pill>;
}
