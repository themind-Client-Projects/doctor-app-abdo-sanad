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
 * `doctorId`, `pharmacyId` and `orderId` are the older contract's fields, kept
 * so the published mobile schema stays valid: a doctor's `doctorId` is ignored
 * for the session's own, and a `pharmacyId` is read as «send to this pharmacy».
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
    orderId: z.string().trim().min(1).optional(),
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

/** Create — as a draft, or sent at once. */
export async function createDocument(identity: Identity, input: DocumentInput, now = new Date()) {
  const { author, body, route, sending } = await prepare(identity, input);
  const row = await prisma.prescription.create({
    data: {
      doctorId: author.doctorId,
      patientId: input.patientId,
      orderId: input.orderId ?? null,
      notes: input.notes || null,
      ...columnsFor(body, route, sending, now),
    },
  });
  if (sending) await announce(row.id);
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
      notes: input.notes || null,
      ...columnsFor(body, route, sending, now),
    },
  });
  if (n.count === 0) fail(409, "تغيّرت الوصفة للتو — حدّث الصفحة");
  if (sending) await announce(id);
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

  // Guarded on the status it was judged against, and re-checked for a press
  // that landed between the read and this write — the section's «استلمت» and
  // the doctor's «إلغاء» arriving together must not both win.
  await prisma.$transaction(async (tx) => {
    const n = await tx.prescription.updateMany({
      where: { id, status: "new" },
      data: { status: "cancelled", cancelledAt: now },
    });
    if (n.count === 0) fail(409, "تغيّرت الوصفة للتو — حدّث الصفحة");
    const raced = await tx.incomingWork.findFirst({
      where: { sourceType: "prescription", sourceId: id, rejectedAt: null, receivedAt: { not: null } },
      select: { id: true },
    });
    if (raced) fail(409, "استلمته الجهة المرسل إليها للتو — لا يمكن إلغاؤه");
  });

  // The section that held it is told; the patient sees «ملغاة» on their copy.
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
async function announce(id: string) {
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
  const title = PRESCRIPTION_KIND_TITLES[row.kind as PrescriptionKind] ?? "وصفة";
  const doctor = row.doctor.user.name ?? "طبيبك";
  const notices: Prisma.NotificationCreateManyInput[] = [
    { userId: row.patientId, title: `${title} جديدة`, body: `من ${doctor}`, type: "prescription_update" },
  ];
  const recipient = row.pharmacyId ?? row.recipientId;
  if (recipient) {
    const partner = await prisma.partner.findUnique({ where: { id: recipient }, select: { userId: true } });
    if (partner) {
      notices.push({ userId: partner.userId, title: `وصل ${title}`, body: `من ${doctor}`, type: "prescription_update" });
    }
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
  action: { recipientId?: string; handled?: boolean; createOrder?: boolean },
  now = new Date()
): Promise<{ orderNumber?: string }> {
  if (!isPlatformRole(identity.role)) fail(403, "التوجيه من مركز الاتصال");
  const row = await prisma.prescription.findFirst({ where: { id, deletedAt: null } });
  if (!row) fail(404, "غير موجود");
  if (row!.routeVia !== "CALL_CENTRE" || row!.status !== "new" || row!.routedAt) {
    fail(409, "هذا الطلب ليس بانتظار التوجيه");
  }
  const kind = row!.kind as PrescriptionKind;
  const type = RECIPIENT_TYPE[kind];

  if (action.recipientId) {
    if (!type) fail(422, "هذا النوع لا يُسند إلى قسم — عالجه ثم علّمه «تمت المعالجة»");
    const partner = await prisma.partner.findFirst({
      where: { id: action.recipientId, type, deletedAt: null, status: "ACTIVE" },
      select: { id: true },
    });
    if (!partner) fail(422, "الجهة غير متاحة لهذا النوع");
  } else if (action.createOrder) {
    return orderFromServiceRequest(identity, row!, now);
  } else if (!action.handled) {
    fail(400, "اختر الجهة أو علّم الطلب كمُعالَج");
  }

  const n = await prisma.prescription.updateMany({
    where: { id, status: "new", routeVia: "CALL_CENTRE", routedAt: null },
    data: {
      routedAt: now,
      routedById: identity.userId,
      ...(action.recipientId
        ? kind === "PHARMACY"
          ? { pharmacyId: action.recipientId }
          : { recipientId: action.recipientId }
        : {}),
    },
  });
  if (n.count === 0) fail(409, "تغيّر الطلب للتو — حدّث الصفحة");
  if (action.recipientId) await announce(id);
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

  return prisma.$transaction(async (tx) => {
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
    return { orderNumber: order.orderNumber };
  });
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
  });
  if (!row) fail(404, "غير موجود");
  if (row!.kind !== "PHARMACY" || row!.routeVia !== "PATIENT" || row!.pharmacyId || row!.status !== "new") {
    fail(409, "هذه الوصفة لا تنتظر اختيار صيدلية");
  }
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
        : // «يطلب توصيلها عبر التطبيق» — the call centre takes it from here.
          { routeVia: "CALL_CENTRE" },
  });
  if (n.count === 0) fail(409, "تغيّرت الوصفة للتو — حدّث الصفحة");
  if ("pharmacyId" in choice) await announce(id);
}

/* --------------------------------- reads ---------------------------------- */

export type DocumentProgress = {
  /** draft | cancelled | awaiting (no one holds it yet) | an incoming stage. */
  state: "draft" | "cancelled" | "awaiting" | IncomingStage;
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
  rows: { id: string; status: string; pharmacyId: string | null; recipientId: string | null }[]
): Promise<Map<string, DocumentProgress>> {
  const ids = rows.map((r) => r.id);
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

    result.set(r.id, {
      state: rejected ? "rejected" : (stage ?? (r.status === "new" ? "awaiting" : (stageFromSource("prescription", r.status) ?? "awaiting"))),
      rejectReason: rejected?.rejectReason ?? null,
      cancellable: cancelVerdict(r.status, Boolean(open?.receivedAt)).ok,
    });
  }
  return result;
}
