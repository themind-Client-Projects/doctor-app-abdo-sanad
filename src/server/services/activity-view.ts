import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { fieldLabel } from "@/lib/field-labels";
import {
  CHANNEL_LABELS,
  ORDER_STATUS_LABELS,
  PARTNER_STATUS_LABELS,
  SERVICE_STATUS_LABELS,
  SERVICE_TYPE_LABELS,
  USER_ROLE_LABELS,
} from "@/lib/labels";
import { AUDIT_ENTITIES } from "@/server/services/audit";

/**
 * سجل النشاطات as the owner reads it.
 *
 * Rows written before `logAction` carry codes («ORDER_SETTLED»), an enum inside
 * the sentence, and an id with no name. History is not rewritten, so it is
 * translated here, once, for every screen that shows the log.
 */

const ACTIONS: Record<string, string> = {
  ORDER_SETTLED: "تسوية طلب",
  SETTLEMENT_REVERSED: "عكس تسوية طلب",
  CASH_COLLECTED: "استلام مبلغ نقدي من المريض",
};

/** Spellings older rows used for an entity that now has one name. */
const ENTITY_ALIASES: Partial<Record<keyof typeof AUDIT_ENTITIES, string[]>> = {
  order: ["Order"],
  blood_bank: ["blood_bank_request"],
};

/** Every stored spelling of one entity — what a filter has to match. */
export const entitySpellings = (entity: string) => [
  entity,
  ...(ENTITY_ALIASES[entity as keyof typeof AUDIT_ENTITIES] ?? []),
];

const canonicalEntity = (raw: string | null) =>
  raw === null
    ? null
    : (Object.entries(ENTITY_ALIASES).find(([, names]) => names?.includes(raw))?.[0] ?? raw);

/** The filter's choices, from the kinds that occur. */
export function entityOptions(raw: (string | null)[]): { value: string; label: string }[] {
  const kinds = new Set(raw.map(canonicalEntity));
  return Object.entries(AUDIT_ENTITIES)
    .filter(([value]) => kinds.has(value))
    .map(([value, label]) => ({ value, label }));
}

/** Fields `field-labels` does not name, because no form field carries them. */
const FIELDS: Record<string, string> = {
  isActive: "الحالة",
  isEnabled: "التفعيل",
  status: "الحالة",
  numericValue: "السعر",
  subtitle: "النص الفرعي",
  placement: "مكان الظهور",
  channel: "الواجهة",
  icon: "الأيقونة",
  approved: "الاعتماد",
  available: "التوفر",
  donorName: "المتبرع",
  drawAppointment: "موعد السحب",
  testStatus: "التحاليل",
  deliveryStatus: "التسليم",
  operationType: "نوع العملية",
  operationPlace: "مكان العملية",
  requestType: "نوع الاستمارة",
  lastDonation: "آخر تبرع",
  residence: "السكن",
  landmark: "أقرب نقطة دالة",
  description: "الوصف",
  complexId: "المجمع",
  governorates: "المحافظات",
  discountType: "نوع الخصم",
};

const VALUES: Record<string, string> = {
  ...SERVICE_TYPE_LABELS,
  ...ORDER_STATUS_LABELS,
  ...PARTNER_STATUS_LABELS,
  ...SERVICE_STATUS_LABELS,
  ...USER_ROLE_LABELS,
  ...CHANNEL_LABELS,
  HOME: "الصفحة الرئيسية",
  HOMECARE: "صفحة الرعاية المنزلية",
  REQUESTER: "طالب دم",
  DONOR: "متبرع",
  MALE: "ذكر",
  FEMALE: "أنثى",
  new: "جديد",
  broadcast: "أُرسل للمتبرعين",
  matched: "تم إيجاد متبرع",
  fulfilled: "مكتمل",
  cancelled: "ملغي",
  APPROVED: "معتمد",
  REJECTED: "مرفوض",
  PERCENTAGE: "نسبة",
  FIXED: "مبلغ ثابت",
};

const ISO = /^\d{4}-\d{2}-\d{2}T/;
/** A cuid: an id tells a reader nothing, so it is never printed. */
const ID = /^c[a-z0-9]{20,}$/;

function valueText(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "نعم" : "لا";
  if (typeof value === "number") return value.toLocaleString("ar-IQ-u-nu-latn");
  if (Array.isArray(value)) return value.length ? value.map(valueText).join("، ") : "—";
  if (typeof value === "object") return "…";
  const text = String(value);
  if (ISO.test(text)) {
    return new Date(text).toLocaleDateString("ar-IQ-u-nu-latn", {
      timeZone: "Asia/Baghdad",
      year: "numeric",
      month: "numeric",
      day: "numeric",
    });
  }
  if (ID.test(text)) return "…";
  return VALUES[text] ?? text;
}

/** «من DOCTOR إلى PATIENT» — the enum an older sentence was built with. */
const arabicAction = (action: string) =>
  ACTIONS[action] ??
  action.replace(/\b[A-Z][A-Z_]{2,}\b/g, (word) => VALUES[word] ?? word);

type Details = {
  subject?: unknown;
  changes?: Record<string, { from: unknown; to: unknown }>;
  amount?: unknown;
  totalAmount?: unknown;
  reason?: unknown;
} & Record<string, unknown>;

const money = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? `${n.toLocaleString("ar-IQ-u-nu-latn")} د.ع` : null;
};

/** What is worth reading out of `details`, as short Arabic lines. */
function detailLines(details: Details | null): string[] {
  if (!details) return [];
  const lines: string[] = [];
  for (const [field, change] of Object.entries(details.changes ?? {})) {
    const label = fieldLabel(field) ?? FIELDS[field];
    // An unnamed field is a column no screen shows; its name would be English.
    if (!label || !change) continue;
    lines.push(`${label}: ${valueText(change.from)} ← ${valueText(change.to)}`);
  }
  const amount = details.amount ?? details.totalAmount;
  if (amount !== undefined && amount !== null) {
    const text = money(amount);
    if (text) lines.push(`المبلغ: ${text}`);
  }
  if (typeof details.reason === "string" && details.reason && !/^[A-Z_]+$/.test(details.reason)) {
    lines.push(`السبب: ${details.reason}`);
  }
  return lines;
}

const SELECT = {
  id: true,
  action: true,
  entityType: true,
  entityId: true,
  details: true,
  createdAt: true,
  user: { select: { id: true, name: true, email: true, role: true } },
} as const satisfies Prisma.ActivityLogSelect;
export const ACTIVITY_SELECT = SELECT;
type Row = Prisma.ActivityLogGetPayload<{ select: typeof SELECT }>;

/** Names for the rows that carry only an id. */
async function subjectsOf(rows: Row[]): Promise<Map<string, string>> {
  const need = (kinds: string[]) => [
    ...new Set(
      rows
        .filter((r) => r.entityId && !(r.details as Details | null)?.subject && kinds.includes(canonicalEntity(r.entityType) ?? ""))
        .map((r) => r.entityId!)
    ),
  ];
  const users = need(["user", "patient_wallet"]);
  const partners = need(["partner", "partner_wallet"]);
  const orders = need(["order", "settlement"]);
  const [u, p, o] = await Promise.all([
    users.length
      ? prisma.user.findMany({ where: { id: { in: users } }, select: { id: true, name: true, email: true } })
      : [],
    partners.length
      ? prisma.partner.findMany({ where: { id: { in: partners } }, select: { id: true, name: true } })
      : [],
    orders.length
      ? prisma.order.findMany({ where: { id: { in: orders } }, select: { id: true, orderNumber: true } })
      : [],
  ]);
  return new Map([
    ...u.map((x): [string, string] => [x.id, x.name ?? x.email ?? ""]),
    ...p.map((x): [string, string] => [x.id, x.name]),
    ...o.map((x): [string, string] => [x.id, `#${x.orderNumber}`]),
  ]);
}

export async function presentActivity(rows: Row[]) {
  const names = await subjectsOf(rows);
  return rows.map((r) => {
    const entity = canonicalEntity(r.entityType);
    const details = r.details as Details | null;
    return {
      id: r.id,
      at: r.createdAt,
      createdAt: r.createdAt,
      action: arabicAction(r.action),
      entityLabel: entity ? (AUDIT_ENTITIES[entity as keyof typeof AUDIT_ENTITIES] ?? null) : null,
      subject:
        (typeof details?.subject === "string" && details.subject) || (r.entityId ? names.get(r.entityId) : null) || null,
      // A sentence that already says the amount does not say it twice.
      lines: detailLines(details).filter((l) => !(l.startsWith("المبلغ") && /\d.*د\.ع/.test(r.action))),
      user: r.user,
    };
  });
}
