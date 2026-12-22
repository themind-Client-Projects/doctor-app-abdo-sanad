import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * سجل النشاطات — one way to write a line in it.
 *
 * The log recorded password resets and top-ups and little else: a price, a
 * commission rate, a contract or a suspended partner could change with nobody
 * able to say who did it or what it was before.
 *
 * `action` is an Arabic sentence, shown as it is. `subject` is the name of what
 * it was done to — an id alone told the owner nothing. Pass the transaction the
 * change is made in, so the two stand or fall together.
 */
export const AUDIT_ENTITIES = {
  user: "مستخدم",
  partner: "شريك",
  contract: "عقد",
  commission_rule: "نسبة",
  service: "خدمة",
  price: "سعر",
  complex: "مجمع",
  plan: "باقة",
  membership: "عضوية",
  campaign: "عرض",
  coupon: "كوبون",
  banner: "إعلان",
  specialty: "تخصص",
  governorate: "محافظة",
  invoice: "فاتورة",
  debt: "دين",
  partner_wallet: "محفظة شريك",
  patient_wallet: "محفظة مريض",
  order: "طلب",
  settlement: "تسوية",
  blood_bank: "مصرف الدم",
  lab_sample: "عينة مختبر",
  radiology_request: "فحص أشعة",
  prescription: "وصفة أو طلب طبيب",
  medical_record: "ملف طبي",
  online_call: "استشارة أونلاين",
  appointment: "موعد",
  file: "صورة أو ملف",
  letterhead: "ترويسة",
  product: "منتج",
  feature_flag: "خيار نظام",
  app_setting: "إعداد",
} as const;
export type AuditEntity = keyof typeof AUDIT_ENTITIES;

export async function logAction(
  entry: {
    userId: string;
    action: string;
    entityType: AuditEntity;
    entityId: string;
    /** The name a person would call it by. */
    subject?: string | null;
    /** Only what changed: `{ price: { from: 5000, to: 6000 } }`. Never a secret. */
    changes?: Record<string, { from: unknown; to: unknown }>;
    /** Anything else worth keeping — a reason, an amount. */
    details?: Record<string, unknown>;
  },
  tx: Prisma.TransactionClient = prisma
) {
  const details = {
    ...(entry.subject ? { subject: entry.subject } : {}),
    ...(entry.changes && Object.keys(entry.changes).length > 0 ? { changes: entry.changes } : {}),
    ...entry.details,
  };
  await tx.activityLog.create({
    data: {
      userId: entry.userId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      details: Object.keys(details).length > 0 ? (JSON.parse(JSON.stringify(details)) as Prisma.InputJsonValue) : undefined,
    },
  });
}

/** The fields an edit really changed, ready for `changes`. */
export function changesOf<T extends Record<string, unknown>>(before: T, after: Partial<T>) {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const [key, to] of Object.entries(after)) {
    if (to === undefined) continue;
    const from = before[key];
    if (JSON.stringify(from) !== JSON.stringify(to)) out[key] = { from, to };
  }
  return out;
}
