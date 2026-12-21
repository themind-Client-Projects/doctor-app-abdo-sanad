import type { Intake } from "@/lib/intake";

/**
 * What the patient wrote, in Arabic, for whoever serves the order.
 *
 * `Order.intake` is written by several forms (`src/lib/intake.ts`) and nothing
 * read it: the home-care assessment (#47) — health status, needs, day, who to
 * call — was saved and seen by nobody.
 */

export type IntakeEntry = { key: string; label: string; value: string; isPhone?: boolean };

/** `Record`, so a key added to the schema without a label fails the build. */
const LABELS: Record<keyof Intake, string> = {
  service: "الخدمة المطلوبة",
  specialty: "التخصص",
  doctorName: "الطبيب",
  preferredDate: "التاريخ المطلوب",
  contactName: "اسم المريض في الاستمارة",
  contactPhone: "هاتف التواصل في الاستمارة",
  healthStatus: "الحالة الصحية",
  careNeeds: "الاحتياجات",
  additionalServices: "خدمات إضافية",
  vehicleType: "نوع المركبة",
  passengerCount: "عدد الركاب",
  tripPlan: "نوع الحجز",
  notes: "ملاحظات الاستمارة",
};

/** Links to another record: the origin is worth reading, the id is not. */
const ORIGINS: Record<string, string> = {
  fromPrescriptionId: "وصفة طبية",
  fromReferralId: "إحالة",
};

/** Codes stored by the home-care form before it sent the names. */
const VALUES: Record<string, string> = {
  blood_sugar: "فحص سكر الدم",
  blood_pressure: "قياس ضغط الدم",
  oxygen: "قياس نسبة الأوكسجين",
};

/** `someNewKey` → «some new key»: a key nobody named yet still gets read. */
const readable = (key: string) => key.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();

const labelOfKey = (key: string) => (LABELS as Record<string, string>)[key] ?? readable(key);

function textOf(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return VALUES[value.trim()] ?? value.trim();
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "نعم" : "لا";
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join("، ");
  return Object.entries(value as Record<string, unknown>)
    .map(([k, v]) => [labelOfKey(k), textOf(v)] as const)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`)
    .join("، ");
}

/** The filled fields, known ones first and in the order a person reads them. */
export function intakeEntries(intake: unknown): IntakeEntry[] {
  if (!intake || typeof intake !== "object" || Array.isArray(intake)) return [];
  const data = intake as Record<string, unknown>;
  const known = Object.keys(LABELS);
  const keys = [...known.filter((k) => k in data), ...Object.keys(data).filter((k) => !known.includes(k))];

  return keys.flatMap((key): IntakeEntry[] => {
    const value = textOf(data[key]);
    if (!value) return [];
    if (ORIGINS[key]) return [{ key, label: "مصدر الطلب", value: ORIGINS[key] }];
    return [{ key, label: labelOfKey(key), value, ...(key === "contactPhone" ? { isPhone: true } : {}) }];
  });
}
