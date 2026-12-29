import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { Identity } from "@/lib/api-auth";
import { isPlatformRole } from "@/lib/roles";
import { resolvePatientForCaller } from "@/server/services/patient-access";
import { prescriptionExpiry } from "@/server/services/referral-forms";
import { complexContextFor, eligibleRecipients } from "@/server/services/referral";
import {
  DETAILS_SCHEMA,
  PRESCRIPTION_KINDS,
  PRESCRIPTION_KIND_TITLES,
  PRESCRIPTION_ROUTES,
  FIELD_SERVICE_REQUESTS,
  RECIPIENT_TYPE,
  cancelVerdict,
  itemCount,
  looseMedicationSchema,
  routeVerdict,
  type DocumentBody,
  type FieldServiceRequest,
  type PrescriptionKind,
  type PrescriptionRoute,
} from "@/server/services/prescription-docs";
import { combinedStage, stageFromSource, type IncomingStage } from "@/server/services/incoming-rules";
import { lockWork, stampDispensing } from "@/server/services/incoming-stamps";
import { logAction } from "@/server/services/audit";
import { orderChanged } from "@/server/services/patient-notices";
import {
  announceWithdrawal,
  madeFrom,
  placeOrder,
  withdrawOrderOf,
  withdrawable,
} from "@/server/services/request-orders";
import { priceOrder } from "@/server/services/orders";
import { normalizePhone } from "@/lib/phone";
import { PRESCRIPTION_CANCELLED, PRESCRIPTION_STAGES, paperLapsed, prescriptionNext, stageVerdict } from "@/lib/clinical-stages";
import { PRESCRIPTION_STATUS_LABELS, labelOf } from "@/lib/labels";
import { alreadyDelivered } from "@/lib/medicine-delivery";


/**
 * The doctor's «وصفة جديدة», end to end — owner's answers #18 and #20–#25.
 * Rules live in `prescription-docs.ts`; this module reaches the database.
 */

export class PrescriptionFlowError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422,
    message: string
  ) {
    super(message);
    this.name = "PrescriptionFlowError";
  }
}

const fail = (status: PrescriptionFlowError["status"], message: string): never => {
  throw new PrescriptionFlowError(status, message);
};

/* ------------------------------- the input -------------------------------- */

/**
 * What the form posts. `.strict()` everywhere, so nothing rides along that the
 * server did not decide to accept — the status, the expiry and every timestamp
 * are the server's.
 *
 * `doctorId` and `pharmacyId` are the older contract's fields, kept so the
 * published mobile schema stays valid: a doctor's `doctorId` is ignored for the
 * session's own, and a `pharmacyId` is read as «send to this pharmacy».
 *
 * No `orderId`: the order a document hangs on is linked by the server. Taken
 * from the body, a doctor could name a stranger's order and read their name and
 * phone back from his own list.
 */
export const documentInputSchema = z
  .object({
    patientId: z.string({ message: "المريض مطلوب" }).trim().min(1, { message: "المريض مطلوب" }),
    kind: z.enum(PRESCRIPTION_KINDS, { message: "نوع الطلب غير صالح" }).default("PHARMACY"),
    medications: z.array(looseMedicationSchema).max(30).optional(),
    details: z.record(z.string(), z.unknown()).optional(),
    notes: z.string().trim().max(1000).optional(),
    route: z
      .object({
        via: z.enum(PRESCRIPTION_ROUTES),
        recipientId: z.string().trim().min(1).optional(),
      })
      .strict()
      .optional(),
    /** «حفظ كمسودة» (#18) or «إرسال الوصفة». */
    status: z.enum(["draft", "new"]).default("new"),
    doctorId: z.string().trim().optional(),
    pharmacyId: z.string().trim().min(1).optional(),
  })
  .strict();

export type DocumentInput = z.infer<typeof documentInputSchema>;

/** Parse the kind-specific half; a shape error is a 400 naming the field. */
function bodyOf(input: DocumentInput): DocumentBody {
  if (input.kind === "PHARMACY") {
    return { kind: "PHARMACY", medications: input.medications ?? [] };
  }
  const parsed = DETAILS_SCHEMA[input.kind].safeParse(input.details ?? {});
  if (!parsed.success) fail(400, parsed.error.issues[0]?.message ?? "بيانات الطلب غير صالحة");
  return { kind: input.kind, details: parsed.data } as DocumentBody;
}

/**
 * The route as asked, filling in what the older contract implied.
 *
 * `null` when the doctor has not chosen yet and nothing can be implied: a lab
 * or radiology request has no «paper only» destination, so it must be told
 * where to go — but only when it is sent. A draft may not know yet.
 */
function routeOf(input: DocumentInput): { via: PrescriptionRoute | null; recipientId: string | null } {
  if (input.route) return { via: input.route.via, recipientId: input.route.recipientId ?? null };
  if (input.pharmacyId) return { via: "DIRECT", recipientId: input.pharmacyId };
  // No pharmacy named: #24 hands the choice to the patient. A referral letter
  // or an «أخرى» with no route is a paper for the patient.
  if (input.kind === "PHARMACY") return { via: "PATIENT", recipientId: null };
  if (input.kind === "DOCTOR" || input.kind === "OTHER") return { via: "NONE", recipientId: null };
  return { via: null, recipientId: null };
}

/* ------------------------------ recipients -------------------------------- */

export type RecipientOption = {
  id: string;
  name: string;
  area: string | null;
  /** In the doctor's own complex — listed first, since #23 sends there. */
  inComplex: boolean;
};

/**
 * Who a doctor may send each kind to.
 *
 * #24 lets a prescription go to a pharmacy «داخل مجمعه أو من القائمة», so a
 * pharmacy list is platform-wide (active pharmacies only — name and area, the
 * same as the patient app's public pharmacy page already shows). #23 sends a
 * lab or radiology request to the section «داخل المجمع», so those come from
 * the doctor's complex only; anything else goes through the call centre.
 */
export async function recipientsFor(identity: Identity, kind: PrescriptionKind): Promise<RecipientOption[]> {
  const type = RECIPIENT_TYPE[kind];
  if (!type) return [];

  const ctx = await complexContextFor(identity);
  const members = ctx
    ? (await eligibleRecipients(ctx)).filter((p) => p.type === type).map((p) => p.id)
    : [];
  const inComplex = new Set(members);

  const rows = await prisma.partner.findMany({
    where: {
      type,
      deletedAt: null,
      status: "ACTIVE",
      ...(type === "PHARMACY" ? {} : { id: { in: members } }),
    },
    select: { id: true, name: true, address: true, governorate: { select: { name: true } } },
    orderBy: { name: "asc" },
    take: 300,
  });

  return rows
    .map((p) => ({
      id: p.id,
      name: p.name,
      area: [p.governorate?.name, p.address].filter(Boolean).join(" · ") || null,
      inComplex: inComplex.has(p.id),
    }))
    .sort((a, b) => Number(b.inComplex) - Number(a.inComplex));
}

async function assertRecipient(identity: Identity, kind: PrescriptionKind, recipientId: string) {
  const allowed = await recipientsFor(identity, kind);
  if (!allowed.some((r) => r.id === recipientId)) {
    fail(422, kind === "PHARMACY" ? "الصيدلية غير متاحة" : "الجهة ليست من أقسام مجمعك");
  }
}

/* --------------------------------- writes --------------------------------- */

type Author = { doctorId: string };

/** The doctor writing — always the session's own profile for a DOCTOR. */
async function authorOf(identity: Identity, input: DocumentInput): Promise<Author> {
  if (identity.role === "DOCTOR") {
    if (!identity.doctorProfileId) fail(403, "لا يوجد ملف طبيب مرتبط بحسابك");
    return { doctorId: identity.doctorProfileId! };
  }
  if (!isPlatformRole(identity.role)) fail(403, "الوصفة يكتبها الطبيب");
  const doctorId = input.doctorId ?? "";
  const exists = await prisma.doctorProfile.findUnique({ where: { id: doctorId }, select: { id: true } });
  if (!exists) fail(422, "الطبيب غير موجود");
  return { doctorId };
}

/**
 * Validate a document for saving or sending.
 *
 * A draft may be incomplete — it is the doctor's notepad mid-consultation —
 * but its shape must still be right, and its patient must be one the doctor
 * is treating. Sending applies #22's minimum: a patient, a kind, and one item.
 */
async function prepare(identity: Identity, input: DocumentInput) {
  const author = await authorOf(identity, input);

  if (identity.role === "DOCTOR") {
    const patient = await resolvePatientForCaller(identity, input.patientId);
    if (!patient) fail(422, "لا يمكن الكتابة لمريض ليس لديك معه حجز أو موعد أو إحالة");
  }

  const body = bodyOf(input);
  const route = routeOf(input);
  const sending = input.status === "new";

  if (sending && itemCount(body) === 0) {
    fail(422, "أضف عنصراً واحداً على الأقل قبل الإرسال");
  }
  if (route.via === null) {
    if (sending) fail(422, "اختر جهة من مجمعك أو «توجيه عام عبر التطبيق»");
  } else {
    const verdict = routeVerdict(input.kind, route.via, route.recipientId);
    if (!verdict.ok) fail(422, verdict.reason);
  }
  if (route.recipientId && identity.role === "DOCTOR") {
    await assertRecipient(identity, input.kind, route.recipientId);
  }

  return { author, body, route, sending };
}

/** The columns a document's body and route write. */
function columnsFor(
  body: DocumentBody,
  route: { via: PrescriptionRoute | null; recipientId: string | null },
  sending: boolean,
  now: Date
) {
  const recipient = route.via === "DIRECT" ? route.recipientId : null;
  return {
    kind: body.kind,
    medications: (body.kind === "PHARMACY" ? body.medications : []) as Prisma.InputJsonValue,
    details: (body.kind === "PHARMACY" ? {} : body.details) as Prisma.InputJsonValue,
    routeVia: route.via,
    // A draft keeps its recipient aside; only a sent document reaches a queue.
    plannedRecipientId: sending ? null : recipient,
    pharmacyId: sending && body.kind === "PHARMACY" ? recipient : null,
    recipientId: sending && body.kind !== "PHARMACY" ? recipient : null,
    status: sending ? "new" : "draft",
    ...(sending
      ? {
          sentAt: now,
          // «صالحة لمدة 30 يوماً من تاريخ الإصدار» — issued when sent, not
          // when the draft was first saved.
          expiresAt: prescriptionExpiry(now),
        }
      : {}),
  };
}

const logSent = (identity: Identity, id: string, kind: string) =>
  logAction({ userId: identity.userId, action: "إرسال وصفة أو طلب", entityType: "prescription", entityId: id, subject: titleOf(kind) });

/** Create — as a draft, or sent at once. */
export async function createDocument(identity: Identity, input: DocumentInput, now = new Date()) {
  const { author, body, route, sending } = await prepare(identity, input);
  const row = await prisma.prescription.create({
    data: {
      doctorId: author.doctorId,
      patientId: input.patientId,
      notes: input.notes || null,
      ...columnsFor(body, route, sending, now),
    },
  });
  if (sending) {
    await logSent(identity, row.id, row.kind);
    await announce(row.id);
  }
  return row;
}

/**
 * Replace a draft, and optionally send it. #25: «لا يمكن التعديل بعد الإرسال» —
 * only a draft is editable, and only by the doctor who wrote it.
 */
export async function updateDraft(identity: Identity, id: string, input: DocumentInput, now = new Date()) {
  const existing = await ownDocument(identity, id);
  if (existing.status !== "draft") fail(409, "لا يمكن تعديل الوصفة بعد إرسالها — يمكنك إلغاؤها فقط");

  const { body, route, sending } = await prepare(identity, input);
  const n = await prisma.prescription.updateMany({
    where: { id, status: "draft" },
    data: {
      patientId: input.patientId,
      // An older draft may carry an order, and that order is one patient's.
      ...(input.patientId !== existing.patientId ? { orderId: null } : {}),
      notes: input.notes || null,
      ...columnsFor(body, route, sending, now),
    },
  });
  if (n.count === 0) fail(409, "تغيّرت الوصفة للتو — حدّث الصفحة");
  if (sending) {
    await logSent(identity, id, body.kind);
    await announce(id);
  }
  return prisma.prescription.findUniqueOrThrow({ where: { id } });
}

/** A draft the doctor no longer wants. Soft, like every clinical delete here. */
export async function discardDraft(identity: Identity, id: string, now = new Date()) {
  const existing = await ownDocument(identity, id);
  if (existing.status !== "draft") fail(409, "تُحذف المسودات فقط — الوصفة المرسلة تُلغى");
  await prisma.prescription.updateMany({ where: { id, status: "draft" }, data: { deletedAt: now } });
}

/** #25 — withdraw a sent document before the recipient has received it. */
export async function cancelDocument(identity: Identity, id: string, now = new Date()) {
  const existing = await ownDocument(identity, id);
  const received = await prisma.incomingWork.findFirst({
    where: { sourceType: "prescription", sourceId: id, rejectedAt: null, receivedAt: { not: null } },
    select: { id: true },
  });
  const verdict = cancelVerdict(existing.status, received !== null);
  if (!verdict.ok) fail(409, verdict.reason);
  // Arranged by the call centre over the phone: nothing here can undo that.
  if (dealtWith(existing) && !existing.orderId) fail(409, "تولّى مركز الاتصال هذا الطلب — تواصل معه لإلغائه");

  // Guarded on the status it was judged against, and re-checked for a press
  // that landed between the read and this write — the section's «استلمت» and
  // the doctor's «إلغاء» arriving together must not both win.
  const orderId = await prisma.$transaction(async (tx) => {
    const n = await tx.prescription.updateMany({
      where: { id, status: "new", routedAt: existing.routedAt, orderId: existing.orderId },
      data: { status: "cancelled", cancelledAt: now },
    });
    if (n.count === 0) fail(409, "تغيّرت الوصفة للتو — حدّث الصفحة");
    // The order it became goes with it, or neither does.
    const order = await withdrawOrderOf(tx, existing, identity.userId, "ألغى الطبيب طلبه");
    if (!order.ok) return fail(409, order.reason);
    await logAction(
      { userId: identity.userId, action: "إلغاء وصفة أو طلب", entityType: "prescription", entityId: id, subject: titleOf(existing.kind) },
      tx
    );
    const raced = await tx.incomingWork.findFirst({
      where: { sourceType: "prescription", sourceId: id, rejectedAt: null, receivedAt: { not: null } },
      select: { id: true },
    });
    if (raced) fail(409, "استلمته الجهة المرسل إليها للتو — لا يمكن إلغاؤه");
    return order.orderId;
  });
  await announceWithdrawal(orderId, "ألغى الطبيب طلبه");

  await tellPatient(existing.patientId, `أُلغيت: ${titleOf(existing.kind)}`, "ألغاها الطبيب — لا حاجة إلى تنفيذها");
  // The section that held it is told too.
  const recipient = existing.pharmacyId ?? existing.recipientId;
  if (recipient) {
    const partner = await prisma.partner.findUnique({ where: { id: recipient }, select: { userId: true } });
    if (partner) {
      await prisma.notification.create({
        data: {
          userId: partner.userId,
          title: "أُلغي طلب",
          body: `ألغى الطبيب ${PRESCRIPTION_KIND_TITLES[existing.kind as PrescriptionKind] ?? "الطلب"}`,
          type: "prescription_update",
        },
      });
    }
  }
}

async function ownDocument(identity: Identity, id: string) {
  const row = await prisma.prescription.findFirst({ where: { id, deletedAt: null } });
  if (!row) fail(404, "غير موجود");
  if (identity.role === "DOCTOR" ? row!.doctorId !== identity.doctorProfileId : !isPlatformRole(identity.role)) {
    fail(404, "غير موجود");
  }
  return row!;
}

/**
 * #23's three destinations, as in-app notices — never push. The patient's copy
 * is the document itself, now visible in their app; this row is what tells
 * them it arrived. The section learns of it the same way.
 */
async function announce(id: string, event: "sent" | "routed" = "sent") {
  const row = await prisma.prescription.findUniqueOrThrow({
    where: { id },
    select: {
      kind: true,
      patientId: true,
      pharmacyId: true,
      recipientId: true,
      doctor: { select: { user: { select: { name: true } } } },
    },
  });
  const title = titleOf(row.kind);
  const doctor = row.doctor.user.name ?? "طبيبك";
  const recipient = row.pharmacyId ?? row.recipientId;
  const partner = recipient
    ? await prisma.partner.findUnique({ where: { id: recipient }, select: { userId: true, name: true } })
    : null;
  // Routing is not a second prescription: the patient read «وصفة طبية جديدة»
  // again each time the call centre named a pharmacy for the same one.
  const notices: Prisma.NotificationCreateManyInput[] = [
    event === "routed" && partner
      ? { userId: row.patientId, title: `وُجّه إلى ${partner.name}`, body: `${title} من ${doctor}`, type: "prescription_update" }
      : { userId: row.patientId, title: NEW_TITLES[row.kind as PrescriptionKind] ?? "وثيقة طبية جديدة", body: `من ${doctor}`, type: "prescription_update" },
  ];
  if (partner) {
    notices.push({ userId: partner.userId, title: `وصلك: ${title}`, body: `من ${doctor}`, type: "prescription_update" });
  }
  // The patient id is a plain column: a notice to an account that is gone
  // would fail its foreign key. Only real users are told.
  const real = new Set(
    (await prisma.user.findMany({ where: { id: { in: notices.map((n) => n.userId) } }, select: { id: true } })).map(
      (u) => u.id
    )
  );
  await prisma.notification.createMany({ data: notices.filter((n) => real.has(n.userId)) });
}

const titleOf = (kind: string) => PRESCRIPTION_KIND_TITLES[kind as PrescriptionKind] ?? "وصفة";

/** Each in its own gender: «طلب تحاليل مختبرية جديدة» read as a mistake. */
const NEW_TITLES: Record<PrescriptionKind, string> = {
  PHARMACY: "وصفة طبية جديدة",
  LAB: "طلب تحاليل جديد",
  RADIOLOGY: "طلب أشعة جديد",
  DOCTOR: "إحالة جديدة إلى طبيب",
  OTHER: "طلب إجراء جديد",
};

/** One notice about a document. The act it reports is done either way. */
async function tellPatient(patientId: string, title: string, body: string) {
  await prisma.notification
    .create({ data: { userId: patientId, title, body, type: "prescription_update" } })
    .catch((e) => console.error("[prescription-flow] patient notice", e instanceof Error ? e.message : e));
}

/** Arranged by the call centre with no section to hold it: handled, or an order. */
const dealtWith = (r: { routedAt: Date | null; pharmacyId: string | null; recipientId: string | null }) =>
  r.routedAt !== null && !r.pharmacyId && !r.recipientId;

const DELIVERED = "سُلّم دواء هذه الوصفة للمريض — لا تُوجَّه إلى صيدلية أخرى";

/* ------------------------------ call centre ------------------------------- */

/**
 * The call centre acting on a «توجيه عام عبر التطبيق» document (#23), or on a
 * patient's request to have a prescription delivered (#24).
 *
 * A pharmacy, lab or radiology request is routed by naming the section — it
 * then lands in that section's incoming table like any direct one. A referral
 * to a doctor or an «أخرى» request has no queue to land in: the call centre
 * arranges it by phone (#31) and marks it handled.
 */
export async function routeByCallCentre(
  identity: Identity,
  id: string,
  action: { recipientId?: string; handled?: boolean; createOrder?: boolean; reopen?: boolean },
  now = new Date()
): Promise<{ orderNumber?: string }> {
  if (!isPlatformRole(identity.role)) fail(403, "التوجيه من مركز الاتصال");
  const row = (await prisma.prescription.findFirst({ where: { id, deletedAt: null } })) ?? fail(404, "غير موجود");
  // Rows older than the form's choice of route carry none, and theirs were
  // always the call centre's to place.
  const ours = row.routeVia === "CALL_CENTRE" || row.routeVia === null;
  if (!ours) {
    fail(409, row.routeVia === "PATIENT" ? "هذه الوصفة بانتظار أن يختار المريض صيدليته" : "وجّه الطبيب هذا الطلب بنفسه");
  }
  if (row.status !== "new") fail(409, "بدأ تنفيذ هذا الطلب أو أُغلق — لا يُعاد توجيهه");
  const kind = row.kind as PrescriptionKind;
  const type = RECIPIENT_TYPE[kind];
  const holder = row.pharmacyId ?? row.recipientId;

  if (row.routedAt || holder) {
    // Correcting a wrong choice: open until the section presses «استلمت».
    if (row.orderId && dealtWith(row)) fail(409, "أصبح طلب خدمة — تابعه من شاشة الطلبات");
    const taken = holder
      ? await prisma.incomingWork.findFirst({
          where: { partnerId: holder, sourceType: "prescription", sourceId: id, rejectedAt: null, receivedAt: { not: null } },
          select: { id: true },
        })
      : null;
    if (taken) fail(409, "استلمته الجهة — لا يُعاد توجيهه الآن");
    if (!action.recipientId && !action.reopen) fail(409, "هذا الطلب ليس بانتظار التوجيه");
  } else if (action.reopen) {
    fail(409, "هذا الطلب بانتظار التوجيه أصلاً");
  }

  if (kind === "PHARMACY" && row.orderId && (action.recipientId || action.reopen)) {
    const order = await prisma.order.findUnique({ where: { id: row.orderId }, select: { status: true, serviceType: true } });
    if (alreadyDelivered(order)) fail(409, DELIVERED);
  }

  // Its order is with the call centre already, and says who works on it.
  if (action.recipientId && (kind === "LAB" || kind === "RADIOLOGY") && row.orderId) {
    const order = await prisma.order.findFirst({
      where: { id: row.orderId, status: { notIn: ["COMPLETED", "CANCELLED"] } },
      select: { orderNumber: true },
    });
    if (order) fail(409, `لهذا الطلب طلب قائم #${order.orderNumber.slice(-8)} — اختر القسم من مركز توزيع المهام لينتقلا معاً`);
  }

  let partner: { id: string; name: string } | null = null;
  if (action.recipientId) {
    if (!type) fail(422, "هذا النوع لا يُسند إلى قسم — عالجه ثم علّمه «تمت المعالجة»");
    if (action.recipientId === holder) fail(409, "هذا الطلب لدى هذه الجهة أصلاً");
    partner = await prisma.partner.findFirst({
      where: { id: action.recipientId, type, deletedAt: null, status: "ACTIVE" },
      select: { id: true, name: true },
    });
    if (!partner) fail(422, "الجهة غير متاحة لهذا النوع");
    // The section could not start on it, only refuse it back to here.
    if (paperLapsed({ expiresAt: row.expiresAt, pharmacy: kind === "PHARMACY", received: false }, now.getTime())) {
      fail(422, kind === "PHARMACY" ? "انتهت صلاحية الوصفة — يلزم إصدار وصفة جديدة" : "انتهت صلاحية الطلب — يلزم إصدار طلب جديد");
    }
  } else if (action.createOrder) {
    return orderFromServiceRequest(identity, row, now);
  } else if (!action.handled && !action.reopen) {
    fail(400, "اختر الجهة أو علّم الطلب كمُعالَج");
  }

  const reprice = await prisma.$transaction(async (tx) => {
    const n = await tx.prescription.updateMany({
      // As it was read: two employees pressing at once route it once.
      where: { id, status: "new", routedAt: row.routedAt, pharmacyId: row.pharmacyId, recipientId: row.recipientId },
      data: {
        routeVia: "CALL_CENTRE",
        routedAt: action.reopen ? null : now,
        routedById: action.reopen ? null : identity.userId,
        ...(kind === "PHARMACY" ? { pharmacyId: partner?.id ?? null } : { recipientId: partner?.id ?? null }),
      },
    });
    if (n.count === 0) fail(409, "تغيّر الطلب للتو — حدّث الصفحة");
    await logAction(
      {
        userId: identity.userId,
        action: partner
          ? `${holder ? "إعادة توجيه" : "توجيه"} طلب طبيب إلى ${partner.name}`
          : action.reopen
            ? "إعادة طلب طبيب إلى قائمة التوجيه"
            : "معالجة طلب طبيب",
        entityType: "prescription",
        entityId: id,
        subject: titleOf(kind),
      },
      tx
    );
    // Its delivery order is picked up from whichever pharmacy now holds it.
    if (kind !== "PHARMACY" || !row.orderId) return null;
    const moved = await tx.order.updateMany({
      where: {
        id: row.orderId,
        serviceType: "MEDICINE_DELIVERY",
        intake: { path: ["fromPrescriptionId"], equals: id },
        status: { in: ["NEW", "ACCEPTED", "ASSIGNED"] },
        paymentStatus: { not: "PAID" },
      },
      data: { assignedPharmacyId: partner?.id ?? null },
    });
    return moved.count > 0 && partner ? row.orderId : null;
  });
  // Best effort, as on assignment: unpriced, the call centre sees it and prices it.
  if (reprice) await priceOrder({ orderId: reprice }).catch(() => undefined);

  if (holder && holder !== partner?.id) {
    const before = await prisma.partner.findUnique({ where: { id: holder }, select: { userId: true } });
    if (before) {
      await prisma.notification.create({
        data: { userId: before.userId, title: "سُحب طلب", body: `${titleOf(kind)} — أعاد مركز الاتصال توجيهه`, type: "prescription_update" },
      });
    }
  }
  if (partner) await announce(id, "routed");
  if (action.handled) await tellPatient(row.patientId, `تمت معالجة ${titleOf(kind)}`, "رتّبه مركز الاتصال");
  return {};
}

/**
 * #31 — the call centre turns a doctor's field-service request into an order:
 * «يذهب الطلب إلى مركز الاتصال (الأدمن) لتوجيهه لأقرب كادر ميداني». The order
 * is NEW, for the prescription's patient and the service the doctor chose, and
 * from there takes the same path as any other — operations assigns the nearest
 * nurse or driver, who accepts on their own dashboard (#33).
 *
 * One transaction, claimed by the same `routedAt IS NULL` guard as every other
 * routing, so two staff pressing at once make one order, not two.
 */
async function orderFromServiceRequest(
  identity: Identity,
  row: { id: string; kind: string; patientId: string; doctorId: string; details: unknown; notes: string | null },
  now: Date
): Promise<{ orderNumber: string }> {
  if (row.kind !== "OTHER") fail(422, "يُحوَّل إلى طلب خدمة طلبُ «أخرى» فقط");
  const details = (row.details ?? {}) as { title?: string; instructions?: string; service?: string };
  const service = details.service as FieldServiceRequest | undefined;
  if (!service || !(FIELD_SERVICE_REQUESTS as readonly string[]).includes(service)) {
    fail(422, "لم يحدد الطبيب الخدمة المطلوبة — عالجه ثم علّمه «تمت المعالجة»");
  }
  const patient = await prisma.user.findUnique({
    where: { id: row.patientId },
    select: { name: true, phone: true, governorateId: true, area: true },
  });
  const doctor = await prisma.doctorProfile.findUnique({
    where: { id: row.doctorId },
    select: { user: { select: { name: true } } },
  });

  const made = await prisma.$transaction(async (tx) => {
    const order = await tx.order.create({
      data: {
        patientId: row.patientId,
        patientName: patient?.name ?? "",
        patientPhone: patient?.phone ?? "",
        serviceType: service!,
        status: "NEW",
        source: "DIRECT",
        governorateId: patient?.governorateId ?? null,
        area: patient?.area ?? null,
        notes: [details.title, details.instructions, row.notes].filter(Boolean).join(" — ") || null,
        intake: { fromPrescriptionId: row.id, doctorName: doctor?.user.name ?? null },
        timeline: {
          create: { step: 1, title: "تم إنشاء الطلب من طلب الطبيب", completedAt: now, completedBy: identity.userId },
        },
      },
      select: { id: true, orderNumber: true },
    });
    const n = await tx.prescription.updateMany({
      where: { id: row.id, status: "new", routeVia: "CALL_CENTRE", routedAt: null },
      data: { routedAt: now, routedById: identity.userId, orderId: order.id },
    });
    if (n.count === 0) fail(409, "تغيّر الطلب للتو — حدّث الصفحة");
    await logAction(
      {
        userId: identity.userId,
        action: `تحويل طلب طبيب إلى طلب خدمة ${order.orderNumber}`,
        entityType: "prescription",
        entityId: row.id,
        subject: titleOf(row.kind),
      },
      tx
    );
    return order;
  });
  // It appeared in the patient's bookings with nothing telling them.
  await orderChanged(made.id, "PLACED", "بطلب من طبيبك");
  return { orderNumber: made.orderNumber };
}

/* -------------------------------- delivery -------------------------------- */

/** What the delivery form opens on: the patient's own contact and address. */
export async function deliveryDefaults(identity: Identity, id: string) {
  if (!isPlatformRole(identity.role)) fail(403, "التوصيل يرتّبه مركز الاتصال");
  const row = (await prisma.prescription.findFirst({ where: { id, deletedAt: null } })) ?? fail(404, "غير موجود");
  const patient = await prisma.user.findUnique({
    where: { id: row.patientId },
    select: {
      name: true,
      phone: true,
      governorateId: true,
      area: true,
      addresses: {
        where: { isDefault: true, deletedAt: null },
        take: 1,
        select: { governorateId: true, area: true, street: true, landmark: true },
      },
    },
  });
  const home = patient?.addresses[0];
  return {
    patientName: patient?.name ?? null,
    patientPhone: patient?.phone ?? null,
    governorateId: home?.governorateId ?? patient?.governorateId ?? null,
    area: home?.area ?? patient?.area ?? null,
    address: [home?.street, home?.landmark].filter(Boolean).join(" — ") || null,
  };
}

/**
 * «إنشاء طلب توصيل» — the patient asked for the medicine to be delivered, and
 * that request was only ever a flag. The employee's press makes ONE
 * MEDICINE_DELIVERY order from it: NEW, like any other, so accepting it and
 * choosing the driver stay the call centre's.
 *
 * Priced at the configured delivery price or left unpriced. What the medicines
 * cost is not in it: the app does not record that.
 */
export async function createDeliveryOrder(
  identity: Identity,
  id: string,
  to: { patientPhone: string; governorateId: string; area?: string; address: string },
  now = new Date()
): Promise<{ orderNumber: string; totalAmount: number | null; pricingError: string | null }> {
  if (!isPlatformRole(identity.role)) fail(403, "التوصيل يرتّبه مركز الاتصال");
  const row = (await prisma.prescription.findFirst({ where: { id, deletedAt: null } })) ?? fail(404, "غير موجود");
  if (row.kind !== "PHARMACY" || !row.wantsDelivery) fail(409, "لم يطلب المريض توصيل هذه الوصفة");
  if (!["new", "preparing", "ready"].includes(row.status)) fail(409, "أُغلقت هذه الوصفة — لا يُنشأ لها توصيل");
  if (row.expiresAt && row.expiresAt.getTime() < now.getTime()) fail(422, "انتهت صلاحية الوصفة — يلزم إصدار وصفة جديدة");
  const phone = normalizePhone(to.patientPhone) ?? fail(422, "رقم هاتف المريض غير صالح");

  const [patient, governorate, linked, doctor] = await Promise.all([
    prisma.user.findUnique({ where: { id: row.patientId }, select: { name: true } }),
    prisma.governorate.findUnique({ where: { id: to.governorateId }, select: { id: true } }),
    row.orderId ? prisma.order.findUnique({ where: { id: row.orderId }, select: { orderNumber: true, status: true } }) : null,
    prisma.doctorProfile.findUnique({ where: { id: row.doctorId }, select: { user: { select: { name: true } } } }),
  ]);
  if (!governorate) fail(422, "المحافظة غير موجودة");
  // A cancelled one may be made again; a live one is the same delivery.
  if (linked && linked.status !== "CANCELLED") fail(409, `لهذه الوصفة طلب قائم #${linked.orderNumber.slice(-8)}`);

  const made = await prisma.$transaction(async (tx) => {
    const order = await tx.order.create({
      data: {
        patientId: row.patientId,
        patientName: patient?.name ?? "",
        patientPhone: phone,
        serviceType: "MEDICINE_DELIVERY",
        status: "NEW",
        source: "DIRECT",
        governorateId: to.governorateId,
        area: to.area || null,
        address: to.address,
        notes: "توصيل أدوية وصفة طبية بطلب المريض",
        assignedPharmacyId: row.pharmacyId,
        operationsEmployeeId: identity.userId,
        intake: { fromPrescriptionId: row.id, doctorName: doctor?.user.name ?? null },
        timeline: {
          create: { step: 1, title: "تم إنشاء الطلب", completedAt: now, completedBy: identity.userId },
        },
      },
      select: { id: true, orderNumber: true },
    });
    // Claimed on what was read: two presses make one delivery.
    const n = await tx.prescription.updateMany({
      where: { id, orderId: row.orderId, pharmacyId: row.pharmacyId, status: row.status },
      data: { orderId: order.id },
    });
    if (n.count === 0) fail(409, "تغيّرت الوصفة للتو — حدّث الصفحة");
    await logAction(
      {
        userId: identity.userId,
        action: `إنشاء طلب توصيل ${order.orderNumber} لوصفة`,
        entityType: "prescription",
        entityId: id,
        subject: `#${id.slice(-8)}`,
      },
      tx
    );
    return order;
  });
  return { orderNumber: made.orderNumber, ...(await placeOrder(made.id, "توصيل وصفتك")) };
}

/* ------------------------------- dispensing ------------------------------- */

/** What the patient reads as a prescription moves. «قيد التجهيز» is not news. */
const DISPENSING_NOTICE: Record<string, { title: string; body: string }> = {
  ready: { title: "وصفتك جاهزة", body: "جهّزتها" },
  delivered: { title: "سُلّمت وصفتك", body: "سلّمتها" },
  returned: { title: "سُجّل إرجاع وصفتك", body: "سجّلت الإرجاع" },
};

export async function dispensingNotice(ids: string[], status: string) {
  const notice = DISPENSING_NOTICE[status];
  if (!notice || ids.length === 0) return;
  const rows = await prisma.prescription.findMany({
    where: { id: { in: ids }, kind: "PHARMACY", status },
    select: { patientId: true, pharmacyId: true, wantsDelivery: true },
  });
  const names = new Map(
    (
      await prisma.partner.findMany({
        where: { id: { in: rows.map((r) => r.pharmacyId).filter((x): x is string => Boolean(x)) } },
        select: { id: true, name: true },
      })
    ).map((p) => [p.id, p.name])
  );
  for (const r of rows) {
    // Handed to whoever delivers it, not to the patient yet.
    const said =
      status === "delivered" && r.wantsDelivery
        ? { title: "خرجت وصفتك من الصيدلية — بانتظار التوصيل", body: "جهّزتها وأرسلتها" }
        : notice;
    await tellPatient(r.patientId, said.title, `${said.body} ${names.get(r.pharmacyId ?? "") ?? "الصيدلية"}`);
  }
}

/**
 * The prescriptions whose own delivery order the call centre has put on hold.
 * The incoming table already refuses to move that order; dispensing it from
 * الوصفات went round the hold.
 */
export async function deliveriesOnHold(
  rows: { id: string; orderId: string | null; pharmacyId: string | null }[]
): Promise<Set<string>> {
  const ids = [...new Set(rows.flatMap((r) => (r.orderId && r.pharmacyId ? [r.orderId] : [])))];
  if (ids.length === 0) return new Set();
  const orders = await prisma.order.findMany({
    where: { id: { in: ids }, status: "DELAYED", assignedPharmacyId: { not: null } },
    select: { id: true, assignedPharmacyId: true },
  });
  const holder = new Map(orders.map((o) => [o.id, o.assignedPharmacyId]));
  return new Set(rows.filter((r) => r.orderId && r.pharmacyId && holder.get(r.orderId) === r.pharmacyId).map((r) => r.id));
}

/** One rung of the dispensing ladder, by the pharmacy or by the call centre for it. */
export async function moveDispensing(
  identity: Identity,
  id: string,
  input: { status: string; pharmacistName?: string },
  now = new Date()
) {
  const row =
    (await prisma.prescription.findFirst({
      where: { id, deletedAt: null },
      include: { order: { select: { status: true, serviceType: true } } },
    })) ?? fail(404, "غير موجود");
  if (row.kind !== "PHARMACY") fail(422, "تتقدّم حالة هذا الطلب من القسم الذي استلمه");
  // Handed over by the driver already: only the record of it is missing.
  const expired = row.expiresAt !== null && row.expiresAt.getTime() < now.getTime() && !alreadyDelivered(row.order);
  const onHold = (await deliveriesOnHold([row])).has(id);
  const v = stageVerdict(input.status, row.status, prescriptionNext(row.status, { pharmacy: Boolean(row.pharmacyId), expired, onHold }), [
    ...PRESCRIPTION_STAGES,
    PRESCRIPTION_CANCELLED,
  ]);
  if (!v.ok) fail(v.status, v.reason);
  const pharmacistName = input.pharmacistName ?? row.pharmacistName;
  // «تم صرف الأدوية» on the form is a box somebody signs.
  if (input.status === "delivered" && !pharmacistName) fail(422, "اكتب اسم الصيدلي الذي صرف الوصفة");

  const data = await prisma.$transaction(async (tx) => {
    // An order's line belongs to all its prescriptions: held before any moves.
    if (row.orderId && row.pharmacyId) await lockWork(tx, row.pharmacyId, "order", row.orderId);
    const n = await tx.prescription.updateMany({
      where: { id, status: row.status },
      data: {
        status: input.status,
        pharmacistName,
        // `dispensedById` is the pharmacy's hand. An employee recording it for
        // them is named in the log, not as the dispenser.
        ...(input.status === "delivered"
          ? { dispensedAt: now, dispensedById: identity.role === "PHARMACY" ? identity.userId : null }
          : {}),
      },
    });
    if (n.count === 0) fail(409, "تغيّرت الوصفة للتو — حدّث الصفحة");
    // The pharmacy's own press. An employee's is theirs, and is in the log.
    if (identity.role === "PHARMACY" && row.pharmacyId) {
      await stampDispensing(tx, { ...row, status: input.status }, { partnerId: row.pharmacyId, userId: identity.userId, now });
    }
    await logAction(
      {
        userId: identity.userId,
        action: `نقل وصفة إلى «${labelOf(PRESCRIPTION_STATUS_LABELS, input.status)}»`,
        entityType: "prescription",
        entityId: id,
        subject: `#${id.slice(-8)}`,
      },
      tx
    );
    return tx.prescription.findUniqueOrThrow({ where: { id } });
  });
  // The driver brought it already: «وصفتك جاهزة» would be news of the past.
  if (!alreadyDelivered(row.order)) await dispensingNotice([id], input.status);
  return data;
}

/* -------------------------------- patient --------------------------------- */

/**
 * #24 — a prescription with no pharmacy named «تظهر للمريض في تطبيقه ليختار
 * الصيدلية أو يطلب توصيلها عبر التطبيق». Only the patient it was written for,
 * only while nobody holds it.
 */
export async function patientChoosesPharmacy(
  patientId: string,
  id: string,
  choice: { pharmacyId: string } | { delivery: true }
) {
  const row = await prisma.prescription.findFirst({
    where: { id, patientId, deletedAt: null, status: { notIn: ["draft"] } },
    include: { order: { select: { status: true, serviceType: true } } },
  });
  if (!row) fail(404, "غير موجود");
  if (row!.kind !== "PHARMACY" || row!.routeVia !== "PATIENT" || row!.pharmacyId || row!.status !== "new") {
    fail(409, "هذه الوصفة لا تنتظر اختيار صيدلية");
  }
  if (alreadyDelivered(row!.order)) fail(409, DELIVERED);
  if (row!.expiresAt && row!.expiresAt.getTime() < Date.now()) fail(422, "انتهت صلاحية الوصفة");

  if ("pharmacyId" in choice) {
    const pharmacy = await prisma.partner.findFirst({
      where: { id: choice.pharmacyId, type: "PHARMACY", deletedAt: null, status: "ACTIVE" },
      select: { id: true },
    });
    if (!pharmacy) fail(422, "الصيدلية غير متاحة");
  }

  const n = await prisma.prescription.updateMany({
    where: { id, patientId, status: "new", routeVia: "PATIENT", pharmacyId: null },
    data:
      "pharmacyId" in choice
        ? { pharmacyId: choice.pharmacyId }
        : // «يطلب توصيلها عبر التطبيق» — the call centre takes it from here,
          // and must be able to tell it from any other request.
          { routeVia: "CALL_CENTRE", wantsDelivery: true },
  });
  if (n.count === 0) fail(409, "تغيّرت الوصفة للتو — حدّث الصفحة");
  // «routed», not «sent»: the patient was told of a new prescription they had
  // just handed to a pharmacy themselves.
  if ("pharmacyId" in choice) await announce(id, "routed");
}

/* --------------------------------- reads ---------------------------------- */

export type DocumentProgress = {
  /** draft | cancelled | awaiting (no one holds it yet) | handled or ordered
   *  (the call centre dealt with it) | returned | an incoming stage. */
  state: "draft" | "cancelled" | "awaiting" | "handled" | "ordered" | "returned" | IncomingStage;
  rejectReason: string | null;
  /** May the doctor still cancel it (#25)? */
  cancellable: boolean;
};

/**
 * Where each document stands, as the doctor's «الحالة» column shows it (#17).
 *
 * Read through the section's own presses, because that is where «استلمت» is
 * recorded: a prescription can be `new` on its own row and already received.
 * A rejection clears the recipient, so the latest rejected work row is what
 * still says why the document came back.
 */
export async function progressOf(
  rows: {
    id: string;
    status: string;
    pharmacyId: string | null;
    recipientId: string | null;
    routeVia: string | null;
    routedAt: Date | null;
    orderId: string | null;
  }[]
): Promise<Map<string, DocumentProgress>> {
  const ids = rows.map((r) => r.id);
  const orders = new Map(
    (
      await prisma.order.findMany({
        where: { id: { in: rows.flatMap((r) => (r.orderId && r.status === "new" ? [r.orderId] : [])) } },
        select: { id: true, status: true, paymentStatus: true, intake: true },
      })
    ).map((o) => [o.id, o])
  );
  /** Withdrawing the document would have to take this order with it, and cannot. */
  const heldByOrder = (r: { id: string; orderId: string | null }) => {
    const order = r.orderId ? orders.get(r.orderId) : undefined;
    return order !== undefined && madeFrom(order.intake, r.id) && !withdrawable(order);
  };
  const work = ids.length
    ? await prisma.incomingWork.findMany({
        where: { sourceType: "prescription", sourceId: { in: ids } },
        orderBy: { createdAt: "desc" },
      })
    : [];

  const result = new Map<string, DocumentProgress>();
  for (const r of rows) {
    if (r.status === "draft" || r.status === "cancelled") {
      result.set(r.id, { state: r.status, rejectReason: null, cancellable: false });
      continue;
    }
    if (dealtWith(r)) {
      result.set(r.id, {
        state: r.orderId ? "ordered" : "handled",
        rejectReason: null,
        cancellable: r.orderId !== null && !heldByOrder(r),
      });
      continue;
    }
    if (r.status === "returned") {
      result.set(r.id, { state: "returned", rejectReason: null, cancellable: false });
      continue;
    }
    const holder = r.pharmacyId ?? r.recipientId;
    const mine = work.filter((w) => w.sourceId === r.id);
    const open = holder ? mine.find((w) => w.partnerId === holder && !w.rejectedAt) : undefined;
    const rejected = !holder ? mine.find((w) => w.rejectedAt) : undefined;

    const stage = holder
      ? combinedStage(
          open ? { receivedAt: open.receivedAt, preparedAt: open.preparedAt, sentAt: open.sentAt, rejectedAt: null } : null,
          stageFromSource("prescription", r.status)
        )
      : null;

    // Refused, but back with the call centre to place elsewhere: nothing for
    // the patient or the doctor to do.
    const withCentre = !holder && r.routeVia === "CALL_CENTRE";
    result.set(r.id, {
      state: rejected && !withCentre ? "rejected" : (stage ?? (r.status === "new" ? "awaiting" : (stageFromSource("prescription", r.status) ?? "awaiting"))),
      rejectReason: rejected?.rejectReason ?? null,
      cancellable: cancelVerdict(r.status, Boolean(open?.receivedAt)).ok && !heldByOrder(r),
    });
  }
  return result;
}
