import type { Prisma } from "@prisma/client";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import type { Identity } from "@/lib/api-auth";
import { isPlatformRole } from "@/lib/roles";
import {
  LAB_SENT,
  LAB_STAGES,
  ORDER_HELD,
  RADIOLOGY_SENT,
  RADIOLOGY_STAGES,
  hasResults,
  imageLinks,
  labNext,
  radiologyNext,
  stageVerdict,
  type NextRung,
} from "@/lib/clinical-stages";
import { LAB_SAMPLE_STATUS_LABELS, RADIOLOGY_STATUS_LABELS, labelOf } from "@/lib/labels";
import { formatDateTime } from "@/lib/format";
import { logAction } from "@/server/services/audit";
import { advanceOrderQuietly } from "@/server/services/orders";
import { notifyPatient } from "@/server/services/patient-notices";
import { patientSummaries } from "@/server/services/patient-contacts";
import { readBody, summaryOf } from "@/server/services/prescription-docs";
import { lockWork, stampReceived, stampStep } from "@/server/services/incoming-stamps";
import { announceRequestOrder, openRequestOrder, type RequestOrder } from "@/server/services/request-orders";

/**
 * Lab samples and radiology studies: who may register one, who may write in it,
 * and what follows when it moves.
 *
 * A row reaches its patient through the ORDER it was booked with, or through
 * the doctor's REQUEST it answers (`prescriptionId`) — or both, since «استلمت»
 * on a request opens an order for it. One row either way, so one result.
 */

export class ClinicalError extends Error {
  constructor(
    readonly status: 403 | 404 | 409 | 422,
    message: string
  ) {
    super(message);
    this.name = "ClinicalError";
  }
}

export const CLINICAL_INCLUDE = {
  order: {
    select: {
      id: true,
      orderNumber: true,
      patientId: true,
      patientName: true,
      patientPhone: true,
      serviceType: true,
      status: true,
      referringPartner: { select: { type: true, name: true, userId: true } },
      assignedDoctor: { select: { name: true, userId: true } },
      prescriptions: {
        where: { deletedAt: null, status: { notIn: ["draft", "cancelled"] } },
        select: { doctor: { select: { userId: true, user: { select: { name: true } } } } },
        take: 1,
      },
    },
  },
  prescription: {
    select: {
      id: true,
      kind: true,
      patientId: true,
      medications: true,
      details: true,
      doctor: { select: { userId: true, user: { select: { name: true } } } },
    },
  },
} as const satisfies Prisma.LabSampleInclude & Prisma.RadiologyRequestInclude;

type LabRow = Prisma.LabSampleGetPayload<{ include: typeof CLINICAL_INCLUDE }>;
type StudyRow = Prisma.RadiologyRequestGetPayload<{ include: typeof CLINICAL_INCLUDE }>;
type Linked = Pick<LabRow, "order" | "prescription">;

/** The doctor waiting for this result: who asked for it, sent the patient, or holds the order. */
function doctorOf(row: Linked): { userId: string; name: string | null } | null {
  if (row.prescription) return { userId: row.prescription.doctor.userId, name: row.prescription.doctor.user.name };
  const o = row.order;
  if (!o) return null;
  if (o.referringPartner?.type === "DOCTOR") return o.referringPartner;
  const wrote = o.prescriptions[0]?.doctor;
  if (wrote) return { userId: wrote.userId, name: wrote.user.name };
  return o.assignedDoctor;
}

const patientIdOf = (row: Linked) => row.order?.patientId ?? row.prescription?.patientId ?? null;

/** The rows this patient's results are, whichever way they are linked. */
export const resultsOfPatient = (patientId: string) =>
  ({
    deletedAt: null,
    OR: [{ order: { is: { patientId, deletedAt: null } } }, { prescription: { is: { patientId, deletedAt: null } } }],
  }) satisfies Prisma.LabSampleWhereInput & Prisma.RadiologyRequestWhereInput;

const nextOfLab = (r: LabRow, results: unknown = r.results): NextRung =>
  labNext(r.status, { result: hasResults(results), doctor: doctorOf(r) !== null, patient: patientIdOf(r) !== null });

const nextOfStudy = (r: StudyRow, report = r.report, images: unknown = r.images): NextRung =>
  radiologyNext(r.status, {
    report: Boolean(report?.trim()),
    images: imageLinks(images).length > 0,
    doctor: doctorOf(r) !== null,
    patient: patientIdOf(r) !== null,
  });

const isHeld = (row: Linked) => row.order?.status === "DELAYED";
/** The lists show the hold on the button, not after it is pressed. */
const unlessHeld = (row: Linked, next: NextRung): NextRung => (next && isHeld(row) ? { ...next, blocked: ORDER_HELD } : next);

/* --------------------------------- reads ---------------------------------- */

async function people(rows: (Linked & { partnerId: string })[]) {
  const [patients, partners] = await Promise.all([
    patientSummaries(rows.map((r) => patientIdOf(r) ?? "")),
    prisma.partner.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.partnerId))] } },
      select: { id: true, name: true },
    }),
  ]);
  const names = new Map(partners.map((p) => [p.id, p.name]));
  return { patients, names };
}

/** What every worklist shows beside the row itself. */
function describe(row: Linked & { partnerId: string }, who: Awaited<ReturnType<typeof people>>, next: NextRung) {
  const { order, prescription } = row;
  const id = patientIdOf(row);
  const account = id ? who.patients.get(id) : undefined;
  return {
    order: order
      ? {
          id: order.id,
          orderNumber: order.orderNumber,
          patientName: order.patientName,
          patientPhone: order.patientPhone,
          /** The visit was called off: the section should know before it goes on. */
          cancelled: order.status === "CANCELLED",
        }
      : null,
    prescription: undefined,
    request: prescription
      ? { id: prescription.id, summary: summaryOf(readBody(prescription.kind, prescription.medications, prescription.details)) }
      : null,
    patient: id
      ? { id, name: order?.patientName ?? account?.name ?? null, phone: order?.patientPhone ?? account?.phone ?? null }
      : null,
    provider: { id: row.partnerId, name: who.names.get(row.partnerId) ?? null },
    doctorName: doctorOf(row)?.name ?? null,
    next,
  };
}

export async function presentSamples(rows: LabRow[]) {
  const who = await people(rows.map((r) => ({ ...r, partnerId: r.labId })));
  return rows.map((r) => ({ ...r, ...describe({ ...r, partnerId: r.labId }, who, unlessHeld(r, nextOfLab(r))) }));
}

export async function presentStudies(rows: StudyRow[]) {
  const who = await people(rows.map((r) => ({ ...r, partnerId: r.centerId })));
  return rows.map((r) => ({ ...r, ...describe({ ...r, partnerId: r.centerId }, who, unlessHeld(r, nextOfStudy(r))) }));
}

/* ------------------------------ registering ------------------------------- */

const KIND = {
  LAB: { slot: "assignedLabId", missing: "المختبر غير موجود", foreign: "هذا الطلب غير مُسند إلى هذا المختبر" },
  RADIOLOGY: { slot: "assignedRadiologyId", missing: "المركز غير موجود", foreign: "هذا الطلب غير مُسند إلى هذا المركز" },
} as const;
type Kind = keyof typeof KIND;

/**
 * Whose row this will be, and what it may be linked to.
 *
 * Any lab, pharmacy, nurse or doctor could post a finished result onto any
 * patient's order, and the patient read it under the assigned lab's name. A row
 * is registered by the section holding the order or the request, and starts
 * empty at the first rung.
 */
async function assertRegistrable(
  identity: Identity,
  kind: Kind,
  input: { partnerId?: string; orderId?: string; prescriptionId?: string }
): Promise<{ partnerId: string; orderId: string | null; prescriptionId: string | null }> {
  const own = identity.role === kind ? identity.partnerId : null;
  if (!own && !isPlatformRole(identity.role)) throw new ClinicalError(403, "ليس لديك صلاحية للوصول إلى هذا المورد");
  const partnerId = own ?? input.partnerId ?? "";
  const partner = await prisma.partner.findFirst({ where: { id: partnerId, type: kind, deletedAt: null }, select: { id: true } });
  if (!partner) throw new ClinicalError(422, KIND[kind].missing);

  if (input.orderId && input.prescriptionId) throw new ClinicalError(422, "اختر الطلب أو وثيقة الطبيب — لا كليهما");
  const theirs = {
    kind,
    recipientId: partnerId,
    deletedAt: null,
    status: { notIn: ["draft", "cancelled"] },
  } satisfies Prisma.PrescriptionWhereInput;
  if (input.orderId) {
    const order = await prisma.order.findFirst({
      where: { id: input.orderId, deletedAt: null },
      select: { status: true, patientId: true, assignedLabId: true, assignedRadiologyId: true },
    });
    if (!order || order[KIND[kind].slot] !== partnerId) throw new ClinicalError(422, KIND[kind].foreign);
    if (order.status === "CANCELLED") throw new ClinicalError(422, "أُلغي هذا الطلب");
    if (order.status === "DELAYED") throw new ClinicalError(409, ORDER_HELD);
    // Chosen by its order, it still answers the doctor's request behind it — the
    // same patient's only, or one person's result would show in another's file.
    const behind = await prisma.prescription.findFirst({
      where: { ...theirs, orderId: input.orderId, patientId: order.patientId },
      select: { id: true },
    });
    return { partnerId, orderId: input.orderId, prescriptionId: behind?.id ?? null };
  }
  if (input.prescriptionId) {
    const request = await prisma.prescription.findFirst({
      where: { ...theirs, id: input.prescriptionId },
      select: { order: { select: { status: true } } },
    });
    if (!request) throw new ClinicalError(422, "طلب الطبيب هذا ليس لدى هذا القسم");
    if (request.order?.status === "DELAYED") throw new ClinicalError(409, ORDER_HELD);
  }
  return { partnerId, orderId: null, prescriptionId: input.prescriptionId ?? null };
}

/** What counts as having reached each step, for work with several tests in it. */
const REACHED = {
  ready: { lab: ["ready", ...LAB_SENT], study: ["report_ready", "images_attached", ...RADIOLOGY_SENT] },
  sent: { lab: [...LAB_SENT], study: [...RADIOLOGY_SENT] },
  withPatient: { lab: ["sent_to_patient"], study: [...RADIOLOGY_SENT] },
} as const;

/**
 * Is every sample and study on this request or order there yet? The first of
 * two tests to finish closed the request, and the second left every list.
 */
async function allReached(
  tx: Prisma.TransactionClient,
  link: { prescriptionId: string } | { orderId: string },
  step: keyof typeof REACHED
) {
  const on = { ...link, deletedAt: null };
  const samples = await tx.labSample.count({ where: { ...on, status: { notIn: [...REACHED[step].lab] } } });
  const studies = await tx.radiologyRequest.count({ where: { ...on, status: { notIn: [...REACHED[step].study] } } });
  return samples + studies === 0;
}

/** A doctor's request follows the work done on it — forward only. */
const REQUEST_LADDER = ["new", "preparing", "ready", "delivered"];
async function syncRequest(
  tx: Prisma.TransactionClient,
  identity: Identity,
  partnerId: string,
  id: string | null,
  to: "preparing" | "ready" | "delivered"
) {
  if (!id) return false;
  if (to !== "preparing") {
    // Two finished in the same moment would each see the other still open.
    await lockWork(tx, partnerId, "prescription", id);
    if (!(await allReached(tx, { prescriptionId: id }, to === "ready" ? "ready" : "sent"))) return false;
  }
  const n = await tx.prescription.updateMany({
    where: { id, status: { in: REQUEST_LADDER.slice(0, REQUEST_LADDER.indexOf(to)) } },
    data: { status: to },
  });
  // The section's own press. An employee's is theirs, and is in the log.
  if (n.count > 0 && identity.partnerId === partnerId) {
    await stampStep(tx, "prescription", id, to, { partnerId, userId: identity.userId, now: new Date() });
  }
  return n.count > 0;
}

/**
 * Registering a sample or a study takes the request up as «استلمت» does: from
 * here the doctor can no longer withdraw it (#25), and it opens the same order.
 * Returns the order the row belongs to — this section's, and still alive.
 */
async function takeUp(tx: Prisma.TransactionClient, kind: Kind, to: Target, identity: Identity) {
  if (to.orderId) {
    // One hand at a time with «رفض» on the incoming table, which empties the slot.
    await lockWork(tx, to.partnerId, "order", to.orderId);
    const order = await tx.order.findFirst({
      where: { id: to.orderId, [KIND[kind].slot]: to.partnerId },
      select: { status: true, referrals: { where: { toPartnerId: to.partnerId }, select: { id: true } } },
    });
    if (!order) throw new ClinicalError(409, MOVED);
    // Asked again under the lock: the patient's cancel takes the same one.
    if (order.status === "CANCELLED") throw new ClinicalError(422, "أُلغي هذا الطلب");
    if (order.status === "DELAYED") throw new ClinicalError(409, ORDER_HELD);
    // Taken up on its own line of that table, unless a doctor's request or a
    // referral is the line. An employee's help is not the section's press.
    if (!to.prescriptionId && order.referrals.length === 0 && identity.partnerId === to.partnerId) {
      await stampReceived(tx, to.orderId, { partnerId: to.partnerId, userId: identity.userId, now: new Date() });
    }
  }
  const taken = await syncRequest(tx, identity, to.partnerId, to.prescriptionId, "preparing");
  const made: RequestOrder | null = taken ? await openRequestOrder(tx, to.prescriptionId!, identity.userId) : null;
  if (to.orderId || !to.prescriptionId) return { orderId: to.orderId, made };
  const own = await tx.order.findFirst({
    where: {
      prescriptions: { some: { id: to.prescriptionId } },
      [KIND[kind].slot]: to.partnerId,
      status: { not: "CANCELLED" },
      deletedAt: null,
    },
    select: { id: true },
  });
  return { orderId: own?.id ?? null, made };
}
type Target = Awaited<ReturnType<typeof assertRegistrable>>;

export async function registerSample(
  identity: Identity,
  input: { labId?: string; sampleType: string; nurseId?: string; orderId?: string; prescriptionId?: string }
) {
  const target = await assertRegistrable(identity, "LAB", { ...input, partnerId: input.labId });
  const { row, made } = await prisma.$transaction(async (tx) => {
    const { orderId, made } = await takeUp(tx, "LAB", target, identity);
    const row = await tx.labSample.create({
      data: {
        labId: target.partnerId,
        sampleType: input.sampleType,
        nurseId: input.nurseId ?? null,
        orderId,
        prescriptionId: target.prescriptionId,
      },
    });
    await logAction(
      { userId: identity.userId, action: "تسجيل استلام عينة", entityType: "lab_sample", entityId: row.id, subject: row.sampleType },
      tx
    );
    return { row, made };
  }, TX_OPTIONS);
  await announceRequestOrder(made);
  return row;
}

export async function registerStudy(
  identity: Identity,
  input: {
    centerId?: string;
    requestType: string;
    equipmentType?: string;
    appointmentDate?: Date | null;
    orderId?: string;
    prescriptionId?: string;
  }
) {
  const target = await assertRegistrable(identity, "RADIOLOGY", { ...input, partnerId: input.centerId });
  const { row, made } = await prisma.$transaction(async (tx) => {
    const { orderId, made } = await takeUp(tx, "RADIOLOGY", target, identity);
    const row = await tx.radiologyRequest.create({
      data: {
        centerId: target.partnerId,
        requestType: input.requestType,
        equipmentType: input.equipmentType ?? null,
        appointmentDate: input.appointmentDate ?? null,
        orderId,
        prescriptionId: target.prescriptionId,
      },
    });
    await logAction(
      { userId: identity.userId, action: "تسجيل فحص أشعة", entityType: "radiology_request", entityId: row.id, subject: row.requestType },
      tx
    );
    return { row, made };
  }, TX_OPTIONS);
  await announceRequestOrder(made);
  if (row.appointmentDate) {
    await tellAppointment(await prisma.radiologyRequest.findUniqueOrThrow({ where: { id: row.id }, include: CLINICAL_INCLUDE }), null);
  }
  return row;
}

/* --------------------------------- moving --------------------------------- */

/**
 * The finding belongs to whoever made it. Before it is sent the admin may help
 * record it; afterwards a change is a correction, and only the provider who
 * wrote it can say it was wrong. An employee never writes one.
 */
function assertMayWrite(identity: Identity, partnerId: string, sent: boolean, what: string) {
  if (identity.partnerId === partnerId) return;
  if (identity.role === "SUPER_ADMIN" && !sent) return;
  throw new ClinicalError(403, sent ? `بعد الإرسال لا يصحّح ${what} إلا من كتبه` : `لا يكتب ${what} إلا الجهة المنفّذة`);
}

/** Steps a visit to a lab or a centre never has: nobody travels to the patient. */
const VISIT_PASS_OVER = [4, 5, 6, 7, 8];
/** At home, the nurse's own five stages (#37) leave these two unrecorded. */
const HOME_PASS_OVER = [4, 8];

type Bridge = { advanced: boolean; reason: string | null };

async function moveOrder(
  order: Linked["order"],
  stepCode: "RESULTS_UPLOADED" | "PATIENT_NOTIFIED",
  actorId: string,
  description: string
): Promise<Bridge> {
  if (!order || order.status === "COMPLETED") return { advanced: false, reason: null };
  if (order.status === "CANCELLED") return { advanced: false, reason: "الطلب المرتبط ملغى" };
  // The order's step speaks for all its tests: the last one takes it.
  const step = stepCode === "RESULTS_UPLOADED" ? "ready" : "withPatient";
  if (!(await allReached(prisma, { orderId: order.id }, step))) return { advanced: false, reason: null };
  const visit = order.serviceType === "LAB_TEST" || order.serviceType === "RADIOLOGY";
  return advanceOrderQuietly({
    orderId: order.id,
    stepCode,
    actorId,
    description,
    mayPassOver: visit ? VISIT_PASS_OVER : HOME_PASS_OVER,
  });
}

/** Where the result came from, in the words the patient knows it by. */
const sourceOf = (row: Linked) =>
  row.order
    ? `طلب #${row.order.orderNumber.slice(-8)}`
    : `بطلب من ${row.prescription?.doctor.user.name ?? "طبيبك"}`;

/** Told, never failing the act: the result is saved whether or not the notice is. */
async function tell(row: Linked, title: string, what: string) {
  const patientId = patientIdOf(row);
  if (!patientId) return;
  await notifyPatient(patientId, { title, body: `${what} — ${sourceOf(row)}`, type: "result_ready" }).catch((e) =>
    console.error("[clinical-results] patient notice", e)
  );
}

/** The patient is the one who attends. Not for a date already past: a walk-in recorded after the fact. */
async function tellAppointment(row: StudyRow, before: Date | null) {
  const at = row.appointmentDate;
  if (!at || row.status !== "scheduled" || row.order?.status === "CANCELLED") return;
  if (at.getTime() < Date.now() || at.getTime() === before?.getTime()) return;
  const centre = await prisma.partner.findUnique({ where: { id: row.centerId }, select: { name: true } });
  await tell(
    row,
    before ? "تغيّر موعد فحصك" : "حُدّد موعد فحصك",
    [row.requestType, formatDateTime(at), centre?.name].filter(Boolean).join(" — ")
  );
}

async function tellDoctor(row: Linked, title: string, what: string) {
  const doctor = doctorOf(row);
  if (!doctor) return;
  const id = patientIdOf(row);
  const name = row.order?.patientName ?? (id ? (await patientSummaries([id])).get(id)?.name : null);
  await prisma.notification
    .create({ data: { userId: doctor.userId, title, body: [name, what].filter(Boolean).join(" — "), type: "result_ready" } })
    .catch((e) => console.error("[clinical-results] doctor notice", e));
}

const asText = (results: unknown) =>
  Object.entries((results ?? {}) as Record<string, unknown>)
    .map(([k, v]) => `${k}: ${typeof v === "object" && v !== null ? String((v as { value?: unknown }).value ?? "") : String(v ?? "")}`)
    .join("، ");

const MOVED = "تغيّر هذا السجل للتو — حُدّثت القائمة، أعد المحاولة";

export async function updateSample(
  identity: Identity,
  id: string,
  input: { status?: string; results?: Record<string, unknown> },
  opts: { syncRequest?: boolean } = {}
) {
  const row = await prisma.labSample.findFirst({ where: { id, deletedAt: null }, include: CLINICAL_INCLUDE });
  if (!row) throw new ClinicalError(404, "غير موجود");
  if (!isPlatformRole(identity.role) && identity.partnerId !== row.labId) {
    throw new ClinicalError(403, "ليس لديك صلاحية للوصول إلى هذا المورد");
  }
  const sent = LAB_SENT.includes(row.status);
  if (input.results !== undefined) {
    assertMayWrite(identity, row.labId, sent, "نتيجة التحليل");
    if (!hasResults(input.results)) throw new ClinicalError(422, "النتيجة لا تُحفظ فارغة");
  }
  if (input.status) {
    // The figures may still be saved; the work does not move on hold.
    if (isHeld(row)) throw new ClinicalError(409, ORDER_HELD);
    const v = stageVerdict(input.status, row.status, nextOfLab(row, input.results ?? row.results), LAB_STAGES);
    if (!v.ok) throw new ClinicalError(v.status, v.reason);
  }
  const rewritten = input.results !== undefined && hasResults(row.results) && asText(row.results) !== asText(input.results);
  const corrected = sent && input.results !== undefined;

  const data = await prisma.$transaction(async (tx) => {
    // Guarded on the stage it was judged against: the lab and an employee
    // pressing together make one move, not two.
    const n = await tx.labSample.updateMany({
      where: { id, status: row.status },
      data: { status: input.status, results: input.results as Prisma.InputJsonValue | undefined },
    });
    if (n.count === 0) throw new ClinicalError(409, MOVED);
    if (opts.syncRequest !== false && input.status) {
      if (input.status === "ready") await syncRequest(tx, identity, row.labId, row.prescriptionId, "ready");
      if (LAB_SENT.includes(input.status)) await syncRequest(tx, identity, row.labId, row.prescriptionId, "delivered");
    }
    if (input.results !== undefined) {
      await logAction(
        {
          userId: identity.userId,
          action: corrected ? "تصحيح نتيجة تحليل بعد إرسالها" : rewritten ? "تعديل نتيجة تحليل قبل إرسالها" : "تسجيل نتيجة تحليل",
          entityType: "lab_sample",
          entityId: id,
          subject: row.sampleType,
          ...(rewritten ? { changes: { results: { from: asText(row.results), to: asText(input.results) } } } : {}),
        },
        tx
      );
    }
    if (input.status) {
      await logAction(
        {
          userId: identity.userId,
          action: `نقل عينة إلى «${labelOf(LAB_SAMPLE_STATUS_LABELS, input.status)}»`,
          entityType: "lab_sample",
          entityId: id,
          subject: row.sampleType,
        },
        tx
      );
    }
    return tx.labSample.findUniqueOrThrow({ where: { id }, include: CLINICAL_INCLUDE });
  }, TX_OPTIONS);

  let order: Bridge = { advanced: false, reason: null };
  if (corrected) {
    await tell(row, "صُحّحت نتيجة تحليلك", row.sampleType);
    await tellDoctor(row, "صُحّحت نتيجة تحليل", row.sampleType);
  }
  if (input.status === "ready") {
    order = await moveOrder(row.order, "RESULTS_UPLOADED", identity.userId, "النتيجة جاهزة في المختبر");
    await tell(row, "نتيجة تحليلك جاهزة لدى المختبر", row.sampleType);
  }
  if (input.status === "sent_to_doctor") await tellDoctor(row, "وصلت نتيجة تحليل", row.sampleType);
  if (input.status === "sent_to_patient") {
    await tell(row, "وصلتك نتيجة تحليلك", row.sampleType);
    order = await moveOrder(row.order, "PATIENT_NOTIFIED", identity.userId, "أُرسلت النتيجة للمريض");
  }
  const [shown] = await presentSamples([data]);
  return { ...shown, order };
}

export async function updateStudy(
  identity: Identity,
  id: string,
  input: { status?: string; report?: string; images?: string[]; equipmentType?: string; appointmentDate?: Date },
  opts: { syncRequest?: boolean } = {}
) {
  const row = await prisma.radiologyRequest.findFirst({ where: { id, deletedAt: null }, include: CLINICAL_INCLUDE });
  if (!row) throw new ClinicalError(404, "غير موجود");
  if (!isPlatformRole(identity.role) && identity.partnerId !== row.centerId) {
    throw new ClinicalError(403, "ليس لديك صلاحية للوصول إلى هذا المورد");
  }
  const sent = RADIOLOGY_SENT.includes(row.status);
  const writes = input.report !== undefined || input.images !== undefined;
  const report = input.report ?? row.report;
  const images = input.images ?? row.images;
  if (writes) {
    assertMayWrite(identity, row.centerId, sent, "تقرير الأشعة");
    if (input.report !== undefined && !input.report.trim()) throw new ClinicalError(422, "التقرير لا يُحفظ فارغاً");
  }
  if (input.status) {
    // The figures may still be saved; the work does not move on hold.
    if (isHeld(row)) throw new ClinicalError(409, ORDER_HELD);
    const v = stageVerdict(input.status, row.status, nextOfStudy(row, report, images), RADIOLOGY_STAGES);
    if (!v.ok) throw new ClinicalError(v.status, v.reason);
  }
  const reworded = Boolean(row.report?.trim()) && input.report !== undefined && input.report !== row.report;
  const corrected = sent && writes;

  const data = await prisma.$transaction(async (tx) => {
    const n = await tx.radiologyRequest.updateMany({
      where: { id, status: row.status },
      data: {
        status: input.status,
        report: input.report,
        images: input.images,
        equipmentType: input.equipmentType,
        appointmentDate: input.appointmentDate,
      },
    });
    if (n.count === 0) throw new ClinicalError(409, MOVED);
    if (opts.syncRequest !== false && input.status) {
      if (input.status === "report_ready") await syncRequest(tx, identity, row.centerId, row.prescriptionId, "ready");
      if (RADIOLOGY_SENT.includes(input.status)) await syncRequest(tx, identity, row.centerId, row.prescriptionId, "delivered");
    }
    const line = (action: string, changes?: Record<string, { from: unknown; to: unknown }>) =>
      logAction(
        { userId: identity.userId, action, entityType: "radiology_request", entityId: id, subject: row.requestType, changes },
        tx
      );
    if (writes) {
      await line(
        corrected ? "تصحيح تقرير أشعة بعد إرساله" : reworded ? "تعديل تقرير أشعة قبل إرساله" : "تسجيل تقرير أشعة",
        reworded ? { report: { from: row.report, to: input.report } } : undefined
      );
    }
    if (input.appointmentDate) await line("تحديد موعد فحص أشعة");
    if (input.status) await line(`نقل فحص أشعة إلى «${labelOf(RADIOLOGY_STATUS_LABELS, input.status)}»`);
    return tx.radiologyRequest.findUniqueOrThrow({ where: { id }, include: CLINICAL_INCLUDE });
  }, TX_OPTIONS);

  await tellAppointment(data, row.appointmentDate);
  let order: Bridge = { advanced: false, reason: null };
  if (corrected) {
    await tell(row, "صُحّح تقرير الأشعة", row.requestType);
    await tellDoctor(row, "صُحّح تقرير أشعة", row.requestType);
  }
  if (input.status === "report_ready") {
    order = await moveOrder(row.order, "RESULTS_UPLOADED", identity.userId, "التقرير جاهز في مركز الأشعة");
    // Written, not yet theirs to open: the notice must not send them to an
    // empty card.
    await tell(row, "كُتب تقرير الأشعة", `${row.requestType} — يصلك في «نتائجي» حين يرسله المركز`);
  }
  if (input.status === "sent_to_doctor") {
    await tellDoctor(row, "وصل تقرير أشعة", row.requestType);
    await tell(row, "وصلك تقرير الأشعة", `${row.requestType} — افتحه من «نتائجي»`);
    order = await moveOrder(row.order, "PATIENT_NOTIFIED", identity.userId, "أُرسل التقرير للمريض");
  }
  const [shown] = await presentStudies([data]);
  return { ...shown, order };
}

/* ------------------------- a doctor's request, sent ----------------------- */

/**
 * «أرسلت» on a doctor's lab or radiology request in the section's incoming
 * table: it sends the result recorded for it.
 *
 * The press used to mark the request complete whether or not anything had been
 * written, and the patient read «مكتملة» beside no result at all.
 */
export async function sendRequestResult(identity: Identity, prescriptionId: string, kind: "LAB" | "RADIOLOGY") {
  const where = { prescriptionId, deletedAt: null };
  if (kind === "LAB") {
    const rows = await prisma.labSample.findMany({ where, select: { id: true, status: true } });
    if (!rows.length || rows.some((r) => r.status !== "ready" && !LAB_SENT.includes(r.status))) {
      throw new ClinicalError(422, "سجّل العينة ونتيجتها من شاشة «العينات»، وانقلها إلى «النتيجة جاهزة» قبل «أرسلت»");
    }
    for (const r of rows) {
      if (r.status === "ready") await updateSample(identity, r.id, { status: "sent_to_doctor" }, { syncRequest: false });
    }
    return;
  }
  const rows = await prisma.radiologyRequest.findMany({ where, select: { id: true, status: true } });
  const written = ["report_ready", "images_attached", ...RADIOLOGY_SENT];
  if (!rows.length || rows.some((r) => !written.includes(r.status))) {
    throw new ClinicalError(422, "سجّل الفحص واكتب تقريره من شاشة «طلبات الأشعة» قبل «أرسلت»");
  }
  for (const r of rows) {
    if (RADIOLOGY_SENT.includes(r.status)) continue;
    // Images recorded but their rung not taken yet: take it on the way.
    const [shown] = await presentStudies([
      await prisma.radiologyRequest.findUniqueOrThrow({ where: { id: r.id }, include: CLINICAL_INCLUDE }),
    ]);
    if (shown.next?.key === "images_attached") {
      await updateStudy(identity, r.id, { status: "images_attached" }, { syncRequest: false });
    }
    await updateStudy(identity, r.id, { status: "sent_to_doctor" }, { syncRequest: false });
  }
}
