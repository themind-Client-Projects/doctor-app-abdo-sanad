import { z } from "zod";
import { MEDICATION_FORMS, RADIOLOGY_EXAM_LABELS } from "@/server/services/referral-forms";

/**
 * «وصفة جديدة» — one form, five documents (owner's answers #20–#24). The rules,
 * with no I/O, so each kind's minimum can be tested without a database.
 *
 * Two decisions the owner's text left to us, made by the user (2026-12-17):
 *  - the five kinds live on `Prescription` rather than being split across it
 *    and `ComplexReferral`; the الإحالات screen stays the member-to-member
 *    referral of answer #31;
 *  - #22 loosens every field but one: a medicine still needs its DOSE. A
 *    doseless prescription once reached a pharmacy and the pharmacist had to
 *    phone the doctor to learn what to hand over. The owner has not ruled on
 *    that narrowing; every other field of every kind is optional, as he asked.
 */

export const PRESCRIPTION_KINDS = ["PHARMACY", "LAB", "RADIOLOGY", "DOCTOR", "OTHER"] as const;
export type PrescriptionKind = (typeof PRESCRIPTION_KINDS)[number];

/** «صيدلية · مختبر · أشعة · طبيب · أخرى» — the choice on the form (#20). */
export const PRESCRIPTION_KIND_LABELS: Record<PrescriptionKind, string> = {
  PHARMACY: "صيدلية",
  LAB: "مختبر",
  RADIOLOGY: "أشعة",
  DOCTOR: "طبيب (إحالة)",
  OTHER: "أخرى",
};

/** The heading printed on the sheet. */
export const PRESCRIPTION_KIND_TITLES: Record<PrescriptionKind, string> = {
  PHARMACY: "وصفة طبية",
  LAB: "طلب تحاليل مختبرية",
  RADIOLOGY: "طلب أشعة",
  DOCTOR: "إحالة إلى طبيب",
  OTHER: "طلب إجراء",
};

export const PRESCRIPTION_ROUTES = ["DIRECT", "CALL_CENTRE", "PATIENT", "NONE"] as const;
export type PrescriptionRoute = (typeof PRESCRIPTION_ROUTES)[number];

/**
 * Which ways each kind may travel.
 *
 * #23: a pharmacy, lab or radiology request goes straight to the chosen
 * section, or — «توجيه عام عبر التطبيق» — to the call centre to route.
 * #24: a prescription with no pharmacy named goes to the PATIENT, who picks
 * one or asks the app to deliver. A referral to a doctor and an «أخرى» request
 * have no section on the platform to land in, so they are either a paper for
 * the patient (NONE) or handed to the call centre to arrange — #31's «طلب
 * توجيه خدمة»: a home nurse, a blood draw, a Warid car.
 */
export const ROUTES_FOR: Record<PrescriptionKind, readonly PrescriptionRoute[]> = {
  PHARMACY: ["DIRECT", "PATIENT", "CALL_CENTRE"],
  LAB: ["DIRECT", "CALL_CENTRE"],
  RADIOLOGY: ["DIRECT", "CALL_CENTRE"],
  DOCTOR: ["NONE", "CALL_CENTRE"],
  OTHER: ["NONE", "CALL_CENTRE"],
};

/** The partner type a DIRECT document of each kind goes to. */
export const RECIPIENT_TYPE: Partial<Record<PrescriptionKind, "PHARMACY" | "LAB" | "RADIOLOGY">> = {
  PHARMACY: "PHARMACY",
  LAB: "LAB",
  RADIOLOGY: "RADIOLOGY",
};

export const ROUTE_LABELS: Record<PrescriptionRoute, string> = {
  DIRECT: "جهة محددة",
  CALL_CENTRE: "توجيه عام عبر التطبيق",
  PATIENT: "يختار المريض الصيدلية",
  NONE: "للمريض فقط",
};

/* --------------------------------- bodies --------------------------------- */

const text = (max: number) => z.string().trim().max(max).optional();

/**
 * One medicine. Name and dose only are required — see the header. The form
 * is the same closed menu the referral form uses; an empty string from an
 * untouched select means "not given".
 */
export const looseMedicationSchema = z
  .object({
    name: z.string().trim().min(1, { message: "اسم الدواء مطلوب" }).max(160),
    form: z.union([z.enum(MEDICATION_FORMS), z.literal("")]).optional(),
    dose: z.string().trim().min(1, { message: "الجرعة مطلوبة لكل دواء" }).max(80),
    route: text(120),
    duration: text(80),
    notes: text(240),
  })
  .strict();

/** «قائمة اختيار التحاليل المطلوبة + حقل ملاحظات سريرية» — #21. */
export const labDetailsSchema = z
  .object({
    tests: z.array(z.string().trim().min(1).max(120)).max(40),
    clinicalNotes: text(1000),
  })
  .strict();

/**
 * «نوع الفحص/الأشعة · المنطقة المطلوب تصويرها · ملاحظات سريرية» — #21.
 *
 * The exam is the referral form's closed menu, for the reason given there: a
 * centre schedules a different machine for each, and free text cannot be
 * scheduled. The region is free text, because «الركبة اليسرى» is not a menu.
 */
export const radiologyDetailsSchema = z
  .object({
    exams: z
      .array(
        z
          .object({
            exam: z.string().refine((v) => v in RADIOLOGY_EXAM_LABELS, { message: "نوع فحص غير معروف" }),
            region: text(160),
          })
          .strict()
      )
      .max(10),
    clinicalNotes: text(1000),
  })
  .strict();

/** «الاختصاص المطلوب · اسم الطبيب/المركز · سبب الإحالة والملخص الطبي» — #21. */
export const doctorDetailsSchema = z
  .object({
    specialty: text(120),
    targetName: text(160),
    reason: text(2000),
  })
  .strict();

/** «عنوان الطلب + حقل نص حر» — #21: علاج طبيعي، تضميد، سحب دم… */
/**
 * #31 — «طلب توجيه خدمة إلى التطبيق»: the doctor asks for a service out in the
 * field, and the call centre routes it to the nearest field worker. These are
 * the owner's three examples: «ممرض منزلي، سحب دم، أو نقل بسيارة وريد».
 */
export const FIELD_SERVICE_REQUESTS = ["NURSING", "HOME_BLOOD_DRAW", "TAXI"] as const;
export type FieldServiceRequest = (typeof FIELD_SERVICE_REQUESTS)[number];
export const FIELD_SERVICE_REQUEST_LABELS: Record<FieldServiceRequest, string> = {
  NURSING: "ممرض منزلي",
  HOME_BLOOD_DRAW: "سحب دم منزلي",
  TAXI: "نقل بسيارة وريد",
};

export const otherDetailsSchema = z
  .object({
    title: text(160),
    instructions: text(2000),
    /** Set when the request is a field service for the call centre (#31). */
    service: z.enum(FIELD_SERVICE_REQUESTS).optional(),
  })
  .strict();

export const DETAILS_SCHEMA = {
  LAB: labDetailsSchema,
  RADIOLOGY: radiologyDetailsSchema,
  DOCTOR: doctorDetailsSchema,
  OTHER: otherDetailsSchema,
} as const;

export type LooseMedication = z.infer<typeof looseMedicationSchema>;
export type LabDetails = z.infer<typeof labDetailsSchema>;
export type RadiologyDetails = z.infer<typeof radiologyDetailsSchema>;
export type DoctorDetails = z.infer<typeof doctorDetailsSchema>;
export type OtherDetails = z.infer<typeof otherDetailsSchema>;

/** The body of a document, whichever kind it is. */
export type DocumentBody =
  | { kind: "PHARMACY"; medications: LooseMedication[] }
  | { kind: "LAB"; details: LabDetails }
  | { kind: "RADIOLOGY"; details: RadiologyDetails }
  | { kind: "DOCTOR"; details: DoctorDetails }
  | { kind: "OTHER"; details: OtherDetails };

/**
 * How many items a document holds — #22's «عنصر واحد على الأقل داخل الطلب».
 *
 * An item is a medicine, a test, an exam; for the two free-text kinds it is
 * any field filled in, since a referral that names only a specialty, or an
 * «أخرى» that is only a title, is still a request the doctor meant.
 */
export function itemCount(body: DocumentBody): number {
  switch (body.kind) {
    case "PHARMACY":
      return body.medications.length;
    case "LAB":
      return body.details.tests.length;
    case "RADIOLOGY":
      return body.details.exams.length;
    case "DOCTOR":
      return [body.details.specialty, body.details.targetName, body.details.reason].filter((v) => v?.trim())
        .length;
    case "OTHER":
      return [body.details.title, body.details.instructions].filter((v) => v?.trim()).length;
  }
}

/** Read a stored document back, never throwing on a row that predates its schema. */
export function readBody(kind: string, medications: unknown, details: unknown): DocumentBody {
  if (kind === "PHARMACY" || !(kind in DETAILS_SCHEMA)) {
    const meds = z.array(z.unknown()).safeParse(medications);
    // Lenient on READ: the dose rule is enforced when a prescription is
    // written, and rows written before it (the seed's `{ name, qty }`) must
    // still show their medicines — a reader that drops a drug it cannot fully
    // parse hides what the patient was actually prescribed.
    const rows = (meds.success ? meds.data : []).flatMap((m) => {
      const raw = (stripExtra(m) ?? {}) as Record<string, unknown>;
      const r = looseMedicationSchema.safeParse({
        ...raw,
        dose: typeof raw.dose === "string" && raw.dose.trim() ? raw.dose : "—",
      });
      return r.success ? [r.data] : [];
    });
    return { kind: "PHARMACY", medications: rows };
  }
  const k = kind as Exclude<PrescriptionKind, "PHARMACY">;
  const parsed = DETAILS_SCHEMA[k].safeParse(details ?? {});
  const empty = {
    LAB: { tests: [] },
    RADIOLOGY: { exams: [] },
    DOCTOR: {},
    OTHER: {},
  }[k];
  return { kind: k, details: parsed.success ? parsed.data : empty } as DocumentBody;
}

/** Old medication rows carry only the six known keys; anything else is dropped. */
function stripExtra(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const { name, form, dose, route, duration, notes } = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries({ name, form, dose, route, duration, notes }).filter(([, v]) => v !== undefined)
  );
}

/** A one-line summary for a table cell: «أوجمنتين 1 جم +2», «CBC، HbA1c». */
export function summaryOf(body: DocumentBody): string {
  const first = (list: string[]) =>
    list.length === 0 ? "—" : list.length === 1 ? list[0] : `${list[0]} +${list.length - 1}`;
  switch (body.kind) {
    case "PHARMACY":
      return first(body.medications.map((m) => m.name));
    case "LAB":
      return first(body.details.tests);
    case "RADIOLOGY":
      return first(body.details.exams.map((e) => RADIOLOGY_EXAM_LABELS[e.exam] ?? e.exam));
    case "DOCTOR":
      return body.details.specialty || body.details.targetName || "إحالة";
    case "OTHER": {
      const service = body.details.service ? FIELD_SERVICE_REQUEST_LABELS[body.details.service] : null;
      return [service, body.details.title].filter(Boolean).join(" — ") || "طلب";
    }
  }
}

/* ------------------------------- lifecycle -------------------------------- */

/**
 * May the doctor still cancel this? #25: «لا يمكن التعديل بعد الإرسال؛ يُسمح
 * للطبيب بالإلغاء فقط طالما أن حالة الطلب لدى القسم المستلم ما زالت (جديد) ولم
 * يتم الضغط على (استلمت)».
 *
 * `received` is whether the section has pressed «استلمت» in its incoming
 * table. A prescription still `new` on its own status can have been received
 * there a moment ago, so the status alone is not the answer.
 */
export function cancelVerdict(status: string, received: boolean): { ok: true } | { ok: false; reason: string } {
  if (status === "draft") return { ok: false, reason: "المسودة لم تُرسل — احذفها بدلاً من إلغائها" };
  if (status === "cancelled") return { ok: false, reason: "الطلب ملغى أصلاً" };
  if (status !== "new" || received) {
    return { ok: false, reason: "استلمته الجهة المرسل إليها — لا يمكن إلغاؤه الآن" };
  }
  return { ok: true };
}

/** Is a route allowed for a kind, and does it carry the recipient it needs? */
export function routeVerdict(
  kind: PrescriptionKind,
  route: PrescriptionRoute,
  recipientId: string | null | undefined
): { ok: true } | { ok: false; reason: string } {
  if (!ROUTES_FOR[kind].includes(route)) {
    return { ok: false, reason: `«${ROUTE_LABELS[route]}» غير متاح لنوع «${PRESCRIPTION_KIND_LABELS[kind]}»` };
  }
  if (route === "DIRECT" && !recipientId) return { ok: false, reason: "اختر الجهة المرسل إليها" };
  if (route !== "DIRECT" && recipientId) return { ok: false, reason: "الجهة تُحدَّد فقط عند الإرسال المباشر" };
  return { ok: true };
}
