import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { BLOOD_TYPE_LABELS, labelOf } from "@/lib/labels";
import { formatDateTime } from "@/lib/format";
import { nonEmpty, phoneField, safeUrl } from "@/lib/validation";

/**
 * The blood-bank request vocabulary, shared by the collection and item routes.
 *
 * The two files had grown their own copies of `bloodType`, `dateValue` and
 * `drawAppointment` — three definitions of the same fact, in the same folder.
 * The item route's copy was already the narrower one: it accepted `status` as a
 * strict enum while the collection route still took `nonEmpty`, so a request
 * could be CREATED in a status no filter matched and no screen could show.
 */

/** The `BloodType` enum from prisma/schema.prisma. */
export const bloodType = z.enum(
  ["A_POS", "A_NEG", "B_POS", "B_NEG", "AB_POS", "AB_NEG", "O_POS", "O_NEG"],
  { message: "زمرة الدم غير صالحة" }
);

/** new → broadcast (أُرسلت للمتبرعين) → matched → fulfilled → cancelled. */
export const requestStatus = z.enum(
  ["new", "broadcast", "matched", "fulfilled", "cancelled"],
  { message: "حالة غير صالحة" }
);

export const requestType = z.enum(["REQUESTER", "DONOR"], { message: "نوع الطلب مطلوب" });

/** An ISO string or epoch number — a bare coercion would also accept booleans. */
const dateValue = z
  .union([z.string(), z.number()])
  .pipe(z.coerce.date({ message: "التاريخ غير صالح" }));

/** `""` and `null` mean "no date" / clear it. */
const nullableDate = z
  .union([z.literal(""), z.null(), dateValue], { message: "التاريخ غير صالح" })
  .transform((value) => (value instanceof Date ? value : null));

/**
 * Optional free text where emptiness CLEARS the column rather than storing a
 * blank that later reads as a real value.
 *
 * Both spellings of empty are accepted. `""` is what a cleared `<input>`
 * produces; `null` is what a client sends for a field that no longer applies —
 * switching an استمارة from طالب دم to متبرع has to blank the operation fields,
 * and it sends `null` for them. Taking only `""` rejected that with
 * "expected string, received null" on a form the user had filled in correctly.
 */
const clearableText = (max: number) =>
  z
    .union([z.null(), z.string().trim().max(max)])
    .transform((v) => (v === null || v === "" ? null : v));

/**
 * One spelling of the gender. The patient's form stores MALE/FEMALE and this
 * screen stored «ذكر»/«أنثى», so each showed the other's records as blank.
 */
const gender = z
  .union([z.null(), z.literal(""), z.enum(["MALE", "FEMALE", "ذكر", "أنثى"])], { message: "الجنس غير صالح" })
  .transform((v) => (v === "ذكر" ? "MALE" : v === "أنثى" ? "FEMALE" : v || null));

/**
 * Everything a blood-bank record holds, minus the derived columns.
 *
 * `broadcastAt` is absent by design: it evidences when the case actually went
 * out to donors, and is stamped server-side from the status.
 */
const fields = {
  /** The toggle at the top of the form: طالب دم or متبرع دم. */
  requestType,
  userId: nonEmpty.optional(),

  // ── Identity ──────────────────────────────────────────────────────────────
  fullName: z.string().trim().min(3, { message: "الاسم الثلاثي مطلوب" }).max(120),
  phone: phoneField,
  // Rendered back to the operations employee reviewing the request, so it goes
  // through `safeUrl` — a `javascript:` photo link would run in their session.
  photoUrl: safeUrl.optional(),
  age: z.number().int().min(1).max(120).nullish(),
  gender: gender.optional(),
  residence: clearableText(240).optional(),
  landmark: clearableText(160).optional(),
  bloodType,
  governorateId: z
    .union([z.literal(""), z.null(), nonEmpty])
    .transform((v) => (v ? v : null))
    .optional(),
  /// آخر تبرع — drives donor eligibility, which is why it is a date not a note.
  lastDonation: nullableDate.optional(),

  // ── REQUESTER only ────────────────────────────────────────────────────────
  operationType: clearableText(160).optional(),
  bagsNeeded: z.number().int().min(1).max(50).nullish(),
  operationPlace: clearableText(240).optional(),

  // ── Workflow — the employee's side, not the form's ────────────────────────
  status: requestStatus,
  /** The registered donor's form; null when the donor is not on our list. */
  donorId: nonEmpty.nullable().optional(),
  donorName: clearableText(120).optional(),
  drawAppointment: nullableDate.optional(),
  testStatus: clearableText(60).optional(),
  deliveryStatus: clearableText(60).optional(),
  notes: clearableText(1000).optional(),
  /** المنطقة — shown on the public donor list (#53). */
  area: clearableText(120).optional(),
};

export const REQUESTER_FIELDS_MESSAGE =
  "نوع العملية وعدد الأكياس ومكان العملية مطلوبة لطلب الدم";

/**
 * A blood REQUEST without an operation, a bag count and a place is not
 * actionable — the employee cannot match donors against it. A DONOR
 * registration carries none of those, which is why this is conditional.
 */
const requesterFieldsPresent = (v: {
  requestType: string;
  operationType?: string | null;
  bagsNeeded?: number | null;
  operationPlace?: string | null;
}) =>
  v.requestType !== "REQUESTER" ||
  Boolean(v.operationType && v.bagsNeeded && v.operationPlace);

// `.strict()` so an unexpected key is a 400 rather than being silently written:
// the body used to be spread straight into Prisma, so any column was writable
// and an unknown blood group crashed as a 500 instead of a 400.
export const createBloodBankRequestSchema = z
  .object({ ...fields, status: requestStatus.default("new") })
  .strict()
  .refine(requesterFieldsPresent, {
    message: REQUESTER_FIELDS_MESSAGE,
    path: ["operationType"],
  });

/**
 * Every field is optional on a patch, and the cross-field rule is NOT checked
 * here — a partial body cannot see the row it is merging into. The item route
 * applies it to the merged result instead.
 */
export const updateBloodBankRequestSchema = z
  .object({
    ...fields,
    /** Judged by the route, which knows the number already stored. */
    phone: z.string().trim().min(1, { message: "رقم الهاتف مطلوب" }).max(32),
    /** #53 — approve (or withdraw approval of) a donor form. Staff only. */
    approved: z.boolean(),
  })
  .partial()
  .strict();

export type CreateBloodBankRequest = z.infer<typeof createBloodBankRequestSchema>;
export type UpdateBloodBankRequest = z.infer<typeof updateBloodBankRequestSchema>;

/* --------------------------------- matching ------------------------------- */

export const GROUP_MISMATCH = "فصيلة المتبرع ليست الفصيلة المطلوبة";

/**
 * Why this donor cannot be put on a request for this group, or null.
 *
 * A match names a donor from the approved list, not any id a client sends — and
 * of the same group only. Which others would do is a doctor's call, never the
 * app's: such a donor is written in by name.
 */
export async function donorRefusal(donorId: string, wanted: string): Promise<string | null> {
  const donor = await prisma.bloodBankRequest.findFirst({
    where: { id: donorId, requestType: "DONOR", approvedAt: { not: null }, available: true, status: { not: "cancelled" } },
    select: { bloodType: true },
  });
  if (!donor) return "المتبرع غير معتمد أو غير متاح الآن";
  return donor.bloodType === wanted ? null : GROUP_MISMATCH;
}

/* --------------------------------- notices -------------------------------- */

type BloodRow = {
  id: string;
  requestType: string;
  userId: string | null;
  status: string;
  bloodType: string;
  donorId: string | null;
  drawAppointment: Date | null;
  approvedAt: Date | null;
};

const REQUEST_NOTICE: Record<string, string> = {
  broadcast: "يجري التواصل مع المتبرعين لطلب الدم",
  matched: "وُجد متبرع لطلب الدم",
  fulfilled: "تم تسليم الدم المطلوب",
  cancelled: "أُلغي طلب الدم",
};

/**
 * What a change to a blood record means to the people in it. Nothing told the
 * patient a donor was found, nor the donor that the form was approved.
 *
 * In-app rows on their own accounts, and never who the other side is: no phone
 * and no name crosses between a donor and a patient (#53).
 */
export async function bloodNotices(before: BloodRow, after: BloodRow) {
  const group = labelOf(BLOOD_TYPE_LABELS, after.bloodType);
  const out: { userId: string; title: string; body: string }[] = [];
  const say = (userId: string | null | undefined, title: string, body: string) => {
    if (userId) out.push({ userId, title, body });
  };
  const draw = after.drawAppointment ? `موعد السحب: ${formatDateTime(after.drawAppointment)}` : null;
  const drawMoved = (before.drawAppointment?.getTime() ?? null) !== (after.drawAppointment?.getTime() ?? null);

  if (after.requestType === "DONOR") {
    if (!before.approvedAt && after.approvedAt) {
      say(after.userId, "اعتُمدت استمارة التبرع", "تظهر الآن في قائمة المتبرعين برمزك وفصيلتك فقط");
    } else if (before.approvedAt && !after.approvedAt) {
      say(after.userId, "أُوقف ظهورك في قائمة المتبرعين", "تواصل مع مركز الاتصال لمعرفة السبب");
    }
    if (before.status !== "cancelled" && after.status === "cancelled") {
      say(after.userId, "أُلغي تسجيلك متبرعاً", "يمكنك التسجيل من جديد متى شئت");
    }
  } else {
    const moved = before.status !== after.status;
    const title = moved ? REQUEST_NOTICE[after.status] : drawMoved && draw ? "حُدّد موعد السحب لطلب الدم" : null;
    const open = after.status !== "fulfilled" && after.status !== "cancelled";
    if (title) say(after.userId, title, [`فصيلة ${group}`, open ? draw : null].filter(Boolean).join(" — "));

    const donorChanged = before.donorId !== after.donorId;
    if (after.donorId && after.status === "matched" && (before.status !== "matched" || donorChanged || drawMoved)) {
      const donor = await prisma.bloodBankRequest.findUnique({ where: { id: after.donorId }, select: { userId: true } });
      say(
        donor?.userId,
        before.status !== "matched" || donorChanged
          ? "اختير تبرعك لطلب دم"
          : before.drawAppointment
            ? "تغيّر موعد التبرع"
            : "حُدّد موعد التبرع",
        draw ?? "سيتصل بك مركز الاتصال لتحديد الموعد"
      );
    }
    // He was told a time and would have gone to it.
    if (before.donorId && before.status === "matched" && (donorChanged || after.status === "cancelled")) {
      const released = await prisma.bloodBankRequest.findUnique({ where: { id: before.donorId }, select: { userId: true } });
      say(released?.userId, "لم يعد تبرعك مطلوباً لهذا الطلب", "شكراً لك — لا حاجة للحضور إلى موعد التبرع");
    }
  }
  if (out.length === 0) return;
  // The change is saved either way; an unsent notice must not undo it.
  await prisma.notification
    .createMany({ data: out.map((n) => ({ ...n, type: "blood_bank" })) })
    .catch((e) => console.error("[blood-bank] notice", e instanceof Error ? e.message : e));
}
