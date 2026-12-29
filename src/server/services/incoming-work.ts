import type { IncomingWork, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  ReferralBillingError,
  checkReferralCompletion,
  completeReferralOrder,
  openReferralOrder,
  priceReferralOrder,
  withdrawReferralOrder,
} from "@/server/services/referral-billing";
import type { Identity } from "@/lib/api-auth";
import { PROVIDER_SLOT, PROVIDER_SLOTS_IN_PRECEDENCE, type ProviderSlot } from "@/lib/order-slots";
import {
  INCOMING_REJECT_REASON_LABELS,
  REFERRAL_STATUS_LABELS,
  SERVICE_TYPE_LABELS,
  labelOf,
  type IncomingRejectReason,
} from "@/lib/labels";
import { logAction } from "@/server/services/audit";
import { ClinicalError, sendRequestResult } from "@/server/services/clinical-results";
import { dispensingNotice } from "@/server/services/prescription-flow";
import { referralLapsed } from "@/server/services/referral";
import {
  announceRefusal,
  announceRequestOrder,
  backToDispatch,
  announceWithdrawal,
  openRequestOrder,
  releaseOrderOf,
  withdrawReceipt,
  type RequestOrder,
} from "@/server/services/request-orders";
import { patientHomeAddresses } from "@/server/services/patient-contacts";
import { alreadyDelivered } from "@/lib/medicine-delivery";
import { LAB_SENT, ORDER_HELD, RADIOLOGY_SENT, paperLapsed } from "@/lib/clinical-stages";
import { PRESCRIPTION_KIND_TITLES, readBody, summaryOf, type PrescriptionKind } from "@/server/services/prescription-docs";
import {
  ACTION_FOR_STAGE,
  OPEN_STAGES,
  PRESCRIPTION_STATUS_AT,
  REFERRAL_STATUS_AT,
  canReject,
  combinedStage,
  isForward,
  nextAction,
  previousStage,
  stageFromSource,
  undoVerdict,
  type IncomingAction,
  type IncomingSource,
  type IncomingStage,
  type Stamps,
} from "@/server/services/incoming-rules";
import { STAMP, lockWork } from "@/server/services/incoming-stamps";

/**
 * جدول العمل الوارد — the database half. Rules live in `incoming-rules.ts`.
 *
 * Owner's answers #9–#16, with four calls the user made where the owner's text
 * did not decide (2026-12-17):
 *  - the table carries orders, prescriptions AND referrals — «جميع الطلبات
 *    الواردة» — not just call-centre orders;
 *  - the existing العينات / الوصفات / طلبات الأشعة screens stay beside it;
 *  - «أرسلت» records the work as done but does not complete or settle an
 *    order: completion still belongs to operations, and the provider-confirms-
 *    cash flow of answer #38 is its own piece of work;
 *  - a rejected order goes back to the call centre (#15), but a rejected
 *    prescription or referral goes back to the DOCTOR who wrote it — the call
 *    centre never routed it and has no screen to route it from.
 */

export const SECTION_ROLES = ["LAB", "PHARMACY", "RADIOLOGY"] as const;
export type SectionRole = (typeof SECTION_ROLES)[number];

export function isSectionRole(role: string): role is SectionRole {
  return (SECTION_ROLES as readonly string[]).includes(role);
}

/** Which order column holds an assignment to each kind of section. */
const SECTION_SLOT = {
  LAB: PROVIDER_SLOT.LAB,
  PHARMACY: PROVIDER_SLOT.PHARMACY,
  RADIOLOGY: PROVIDER_SLOT.RADIOLOGY,
} as const satisfies Record<SectionRole, ProviderSlot>;

export class IncomingError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422,
    message: string
  ) {
    super(message);
    this.name = "IncomingError";
  }
}

/**
 * Whose work is this caller looking at?
 *
 * A section sees its own. SUPER_ADMIN sees every section's, because answer #11
 * makes the admin the only one who can undo a step after five minutes — they
 * need a place to find the row. OPERATIONS is not given it: they route work,
 * they do not undo a section's record of doing it.
 */
type Scope = { kind: "section"; partnerId: string; role: SectionRole } | { kind: "admin" };

export function scopeFor(identity: Identity): Scope {
  if (identity.role === "SUPER_ADMIN") return { kind: "admin" };
  if (isSectionRole(identity.role) && identity.partnerId) {
    return { kind: "section", partnerId: identity.partnerId, role: identity.role };
  }
  // A section account with no partner row would otherwise match everything
  // through an empty filter. Fails closed.
  throw new IncomingError(403, "هذا الحساب غير مرتبط بقسم");
}

/* ------------------------------- the row ---------------------------------- */

export type IncomingSender = {
  /** «اسم الطبيب المُحيل» / «موظف مركز الاتصال» / «طلب مباشر من المريض» — #12. */
  kind: "referrer" | "call_centre" | "patient";
  label: string;
  name: string | null;
};

export type IncomingRow = {
  /** Unique per row on screen — an archived rejection and a later re-send of
   *  the same order are two rows. */
  key: string;
  workId: string | null;
  sourceType: IncomingSource;
  sourceId: string;
  partnerId: string;
  /** Only filled for the admin, who sees every section's work at once. */
  partnerName: string | null;
  reference: string;
  title: string;
  patient: { id: string; name: string | null; phone: string | null };
  address: string | null;
  sender: IncomingSender;
  arrivedAt: Date;
  /** #14 — the full amount to collect, from the moment the work arrives.
   *  `null` when nothing has priced it: a prescription or referral carries no
   *  price, and an unpriced order has none yet. Never a guessed zero. */
  amount: number | null;
  /** #28/#38 — «أرسلت» collects this amount in cash, to be confirmed. */
  cashDue?: boolean;
  currency: string;
  stage: IncomingStage;
  receivedAt: Date | null;
  preparedAt: Date | null;
  sentAt: Date | null;
  rejectedAt: Date | null;
  rejectReason: string | null;
  next: "receive" | "prepare" | "send" | null;
  canReject: boolean;
  undo: { allowed: boolean; until: Date | null; reason: string | null };
  /** Prescriptions folded into this order row — see `listIncoming`. */
  linkedPrescriptions: number;
  /** The order a doctor's request opened, so no list offers the work twice. */
  orderId?: string | null;
  /** What happened to it outside this table: held, cancelled, expired, returned. */
  note: string | null;
  /** What the patient or the call centre wrote on an order: which test, when. */
  request: { notes: string | null; intake: Prisma.JsonValue } | null;
  /** Nothing may be pressed: held by the call centre, or on a paper past its
   *  date (which may still be refused, even after «استلمت»). */
  blocked: "held" | "lapsed" | null;
  /** The order was completed before this section sent its result: «مكتمل», not
   *  «مُرسَل». */
  resultMissing?: boolean;
  /** «أرسلت» dispenses a prescription: the pharmacist's name signs for it. */
  needsPharmacist: boolean;
  /** Whose hands a refusal puts it back in. */
  refusalGoesTo: "call_centre" | "doctor" | "patient";
};

/** The source half of a row, before the section's presses are laid on it. */
type Candidate = Omit<
  IncomingRow,
  | "key"
  | "workId"
  | "partnerName"
  | "stage"
  | "receivedAt"
  | "preparedAt"
  | "sentAt"
  | "rejectedAt"
  | "rejectReason"
  | "next"
  | "canReject"
  | "undo"
> & {
  status: string;
  /** Said by the candidate when its status alone does not tell. */
  sourceStage?: IncomingStage | null;
  touchedAt: Date;
  /** A sample or a study is registered on the order: «استلمت» stays taken. */
  worked?: boolean;
  /** The driver handed the medicine over already: nothing left to refuse. */
  delivered?: boolean;
  /** The same work's other line — a delivery and the prescriptions in it —
   *  whose presses are part of this one's record. */
  alsoOn: { sourceType: IncomingSource; sourceId: string }[];
};

/* ------------------------------- loaders ---------------------------------- */

const ORDER_SELECT = {
  id: true,
  orderNumber: true,
  patientId: true,
  patientName: true,
  patientPhone: true,
  serviceType: true,
  status: true,
  area: true,
  address: true,
  totalAmount: true,
  currency: true,
  notes: true,
  intake: true,
  createdAt: true,
  updatedAt: true,
  assignedLabId: true,
  assignedPharmacyId: true,
  assignedRadiologyId: true,
  operationsEmployeeId: true,
  governorate: { select: { name: true } },
  referringPartner: { select: { name: true, type: true } },
  timeline: { where: { step: 1 }, select: { completedBy: true } },
  prescriptions: { where: { deletedAt: null }, select: { id: true, pharmacyId: true, kind: true, recipientId: true, status: true, expiresAt: true } },
  referrals: { select: { toPartnerId: true } },
  labSamples: { where: { deletedAt: null }, select: { labId: true, status: true } },
  radiologyRequests: { where: { deletedAt: null }, select: { centerId: true, status: true } },
} satisfies Prisma.OrderSelect;

type OrderRecord = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

const PRESCRIPTION_SELECT = {
  id: true,
  patientId: true,
  pharmacyId: true,
  recipientId: true,
  kind: true,
  orderId: true,
  status: true,
  expiresAt: true,
  medications: true,
  details: true,
  createdAt: true,
  updatedAt: true,
  doctor: { select: { user: { select: { name: true } } } },
  routeVia: true,
  // What «استلمت» on a lab or radiology request opened: its amount to collect.
  order: { select: { totalAmount: true, currency: true, status: true, serviceType: true } },
} satisfies Prisma.PrescriptionSelect;

type PrescriptionRecord = Prisma.PrescriptionGetPayload<{ select: typeof PRESCRIPTION_SELECT }>;

/**
 * The section holding a prescription. A PHARMACY one is held through
 * `pharmacyId`, which every pharmacy count and queue is keyed on; a LAB or
 * RADIOLOGY request from the five-kind form (#20) through `recipientId`.
 */
function holderOf(p: { kind: string; pharmacyId: string | null; recipientId: string | null }): string | null {
  return p.kind === "PHARMACY" ? p.pharmacyId : p.recipientId;
}

const REFERRAL_SELECT = {
  id: true,
  seq: true,
  title: true,
  status: true,
  toPartnerId: true,
  patientId: true,
  patientName: true,
  patientPhone: true,
  createdAt: true,
  updatedAt: true,
  expiresAt: true,
  fromPartner: { select: { name: true, type: true } },
  toPartner: { select: { type: true } },
  // #28 — a lab, radiology or pharmacy referral carries the order «استلمت» opened.
  order: { select: { totalAmount: true, paymentStatus: true, status: true } },
} satisfies Prisma.ComplexReferralSelect;

type ReferralRecord = Prisma.ComplexReferralGetPayload<{ select: typeof REFERRAL_SELECT }>;

/** The sections an order is assigned to — one row for each. */
function orderPairs(orders: OrderRecord[], scope: Scope): Pair<OrderRecord>[] {
  return orders.flatMap((o) => orderPartners(o, scope).map((partnerId) => ({ record: o, partnerId })));
}

function orderPartners(o: OrderRecord, scope: Scope): string[] {
  const held =
    scope.kind === "section"
      ? [o[SECTION_SLOT[scope.role]]].filter((id) => id === scope.partnerId)
      : [o.assignedLabId, o.assignedPharmacyId, o.assignedRadiologyId];
  return held.filter((id): id is string => Boolean(id) && !hasOwnRow(o, id!));
}

/**
 * An order opened by «استلمت» on a referral or a doctor's request is that same
 * work, already in the table under its own name and carrying the amount. Listed
 * again it was a second «جديد» for something already taken up.
 */
const hasOwnRow = (o: OrderRecord, partnerId: string) =>
  o.referrals.some((r) => r.toPartnerId === partnerId) ||
  o.prescriptions.some((p) => isSectionRequest(p.kind) && p.recipientId === partnerId && p.status !== "cancelled");

const isSectionRequest = (kind: string) => kind === "LAB" || kind === "RADIOLOGY";

/**
 * «المرسل» — answer #12.
 *
 * A referring complex member is named first: that is the «الطبيب المُحيل». Then
 * whoever RAISED the order, read from the creation step: an operations account
 * is the call centre, a patient account is «طلب مباشر من المريض».
 *
 * Orders created before the creation step recorded its author fall back to the
 * employee who accepted the order. That is the call centre when one handled it
 * and the patient otherwise — the best the stored record can say, and the
 * fallback stops mattering as those orders age out.
 */
export function orderSender(
  o: {
    referringPartner: { name: string; type: string } | null;
    timeline: { completedBy: string | null }[];
    operationsEmployeeId: string | null;
  },
  users: Map<string, { name: string | null; role: string }>
): IncomingSender {
  if (o.referringPartner) {
    return {
      kind: "referrer",
      label: o.referringPartner.type === "DOCTOR" ? "الطبيب المُحيل" : "مُحيل",
      name: o.referringPartner.name,
    };
  }
  const creatorId = o.timeline[0]?.completedBy ?? null;
  const creator = creatorId ? users.get(creatorId) : undefined;
  if (creator) {
    return creator.role === "PATIENT"
      ? { kind: "patient", label: "طلب مباشر من المريض", name: null }
      : { kind: "call_centre", label: "مركز الاتصال", name: creator.name };
  }
  const employee = o.operationsEmployeeId ? users.get(o.operationsEmployeeId) : undefined;
  if (employee) return { kind: "call_centre", label: "مركز الاتصال", name: employee.name };
  return { kind: "patient", label: "طلب مباشر من المريض", name: null };
}

/** What the call centre or the patient did to the order behind the work. */
const orderNote = (status: string | undefined) =>
  status === "DELAYED"
    ? "معلّق من مركز الاتصال"
    : status === "CANCELLED"
      ? "أُلغي طلب المريض — لا مبلغ يُحصَّل"
      : null;

/** Not handed over, sent or closed yet. */
const OPEN_PRESCRIPTION = ["new", "preparing", "ready"];
const OPEN_REFERRAL = ["sent", "received", "in_progress"];

/** Its delivery finished with nothing recorded here: only «أرسلت» is left, for
 *  the pharmacist's name. */
const handedOver = (p: Pick<PrescriptionRecord, "kind" | "status" | "order">) =>
  p.kind === "PHARMACY" && OPEN_PRESCRIPTION.includes(p.status) && alreadyDelivered(p.order);

const prescriptionLapsed = (p: { kind: string; status: string; expiresAt: Date | null }) =>
  OPEN_PRESCRIPTION.includes(p.status) &&
  paperLapsed({ expiresAt: p.expiresAt, pharmacy: p.kind === "PHARMACY", received: p.status !== "new" });

/** An order is stopped by the oldest prescription it still has to hand over. */
const orderLapsed = (o: OrderRecord, partnerId: string) =>
  !["COMPLETED", "CANCELLED"].includes(o.status) &&
  o.prescriptions.some((p) => p.pharmacyId === partnerId && prescriptionLapsed(p));

const sourceLapsed = (source: Loaded, partnerId: string) =>
  source.type === "order"
    ? orderLapsed(source.record, partnerId)
    : source.type === "prescription"
      ? !handedOver(source.record) && prescriptionLapsed(source.record)
      : OPEN_REFERRAL.includes(source.status) && referralLapsed(source.record);

/** The samples and studies this section registered on an order: sent, or not yet. */
const workOn = (o: OrderRecord, partnerId: string): boolean[] => [
  ...o.labSamples.filter((s) => s.labId === partnerId).map((s) => LAB_SENT.includes(s.status)),
  ...o.radiologyRequests.filter((r) => r.centerId === partnerId).map((r) => RADIOLOGY_SENT.includes(r.status)),
];

/** Does this order owe the patient a result? A home blood draw is sold as the draw itself. */
const owesResult = (o: OrderRecord, partnerId: string) =>
  (o.assignedLabId === partnerId && (o.serviceType === "LAB_TEST" || o.serviceType === "HOME_LAB_TEST")) ||
  (o.assignedRadiologyId === partnerId && o.serviceType === "RADIOLOGY");

/** Completed by the nurse or the call centre before this section sent all it owes. */
const resultMissingNote = (o: OrderRecord, partnerId: string): string | null => {
  const work = workOn(o, partnerId);
  if (o.status !== "COMPLETED" || (work.length > 0 ? work.every(Boolean) : !owesResult(o, partnerId))) return null;
  if (o.assignedLabId === partnerId) return "اكتمل الطلب قبل إرسال نتيجته — سجّل العينة ونتيجتها من شاشة «العينات»";
  if (o.assignedRadiologyId === partnerId) return "اكتمل الطلب ولم يُرسل تقريره إلى المريض";
  return null;
};

/** A source record as seen by one section — one table row's worth. */
type Pair<R> = { record: R; partnerId: string };

/**
 * Where an order stands for one section. The order's own status says nothing of
 * the medicine it carries: a delivery opened for a prescription already prepared
 * came back to the pharmacy as «جديد» — to be received, prepared, or refused
 * again. The least advanced of its prescriptions says how far the work is. And a
 * lab with a sample of it registered has taken it up, whether or not it pressed.
 */
function orderStage(o: OrderRecord, partnerId: string): IncomingStage | null {
  const own = stageFromSource("order", o.status);
  if (own !== "new") return own;
  if (workOn(o, partnerId).length > 0) return "received";
  const carried = o.prescriptions
    .filter((p) => p.pharmacyId === partnerId)
    .map((p) => stageFromSource("prescription", p.status))
    .filter((s): s is IncomingStage => s !== null);
  return carried.reduce<IncomingStage | null>((least, s) => (least === null || isForward(s, least) ? s : least), null) ?? own;
}

async function orderCandidates(pairs: Pair<OrderRecord>[]): Promise<Candidate[]> {
  const orders = pairs.map((p) => p.record);
  const userIds = orders.flatMap((o) =>
    [o.timeline[0]?.completedBy, o.operationsEmployeeId].filter((id): id is string => Boolean(id))
  );
  const users = new Map(
    (
      await prisma.user.findMany({
        where: { id: { in: [...new Set(userIds)] } },
        select: { id: true, name: true, role: true },
      })
    ).map((u) => [u.id, u])
  );

  return pairs.map(({ record: o, partnerId }) => ({
      sourceType: "order" as const,
      sourceId: o.id,
      partnerId,
      reference: `#${o.orderNumber.slice(-8)}`,
      title: labelOf(SERVICE_TYPE_LABELS, o.serviceType),
      patient: { id: o.patientId, name: o.patientName, phone: o.patientPhone },
      address: [o.governorate?.name, o.area, o.address].filter(Boolean).join(" · ") || null,
      sender: orderSender(o, users),
      arrivedAt: o.createdAt,
      amount: o.totalAmount === null ? null : Number(o.totalAmount),
      currency: o.currency,
      status: o.status,
      sourceStage: orderStage(o, partnerId),
      touchedAt: o.updatedAt,
      linkedPrescriptions: o.prescriptions.filter((p) => p.pharmacyId === partnerId).length,
      worked: workOn(o, partnerId).length > 0,
      alsoOn: o.prescriptions
        .filter((p) => p.pharmacyId === partnerId)
        .map((p) => ({ sourceType: "prescription" as const, sourceId: p.id })),
      resultMissing: resultMissingNote(o, partnerId) !== null,
      note: orderNote(o.status) ?? (orderLapsed(o, partnerId) ? "انتهت صلاحية الوصفة" : resultMissingNote(o, partnerId)),
      // Not for a section that refused it: the work is no longer theirs.
      request: [o.assignedLabId, o.assignedPharmacyId, o.assignedRadiologyId].includes(partnerId)
        ? { notes: o.notes, intake: o.intake }
        : null,
      blocked: o.status === "DELAYED" ? ("held" as const) : orderLapsed(o, partnerId) ? ("lapsed" as const) : null,
      needsPharmacist: o.prescriptions.some((p) => p.pharmacyId === partnerId),
      refusalGoesTo: "call_centre" as const,
  }));
}

async function prescriptionCandidates(pairs: Pair<PrescriptionRecord>[]): Promise<Candidate[]> {
  const ids = pairs.map((r) => r.record.patientId);
  const [people, homes] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, name: true, phone: true },
    }),
    patientHomeAddresses(ids),
  ]);
  const byId = new Map(people.map((u) => [u.id, u]));

  return pairs.map(({ record: p, partnerId }) => {
    const person = byId.get(p.patientId);
    const body = readBody(p.kind, p.medications, p.details);
    const heading = PRESCRIPTION_KIND_TITLES[p.kind as PrescriptionKind] ?? "وصفة طبية";
    // Neither is news to a section that no longer holds it.
    const holds = holderOf(p) === partnerId;
    const delivered = holds && handedOver(p);
    const lapsed = holds && !delivered && prescriptionLapsed(p);
    return {
        sourceType: "prescription" as const,
        sourceId: p.id,
        partnerId,
        reference: p.id.slice(-8),
        title: `${heading} — ${summaryOf(body)}`,
        patient: { id: p.patientId, name: person?.name ?? null, phone: person?.phone ?? null },
        address: homes.get(p.patientId) ?? null,
        sender: { kind: "referrer" as const, label: "الطبيب المُحيل", name: p.doctor.user.name },
        arrivedAt: p.createdAt,
        // Collected at the door already, for one the driver delivered.
        amount: p.order?.totalAmount && p.order.status !== "CANCELLED" && !delivered ? Number(p.order.totalAmount) : null,
        currency: p.order?.currency ?? "IQD",
        status: p.status,
        touchedAt: p.updatedAt,
        linkedPrescriptions: 0,
        orderId: p.orderId,
        request: null,
        delivered,
        alsoOn: p.orderId ? [{ sourceType: "order" as const, sourceId: p.orderId }] : [],
        note:
          p.status === "returned"
            ? "أُرجعت الوصفة بعد تسليمها"
            : delivered
              ? "سُلّم الدواء للمريض — سجّل الصرف باسم الصيدلي"
              : ((isSectionRequest(p.kind) ? orderNote(p.order?.status) : null) ??
                (lapsed ? (p.kind === "PHARMACY" ? "انتهت صلاحية الوصفة" : "انتهت صلاحية الطلب") : null)),
        blocked:
          isSectionRequest(p.kind) && p.order?.status === "DELAYED" ? ("held" as const) : lapsed ? ("lapsed" as const) : null,
        needsPharmacist: p.kind === "PHARMACY",
        // On a paper past its date no pharmacy can be chosen: the doctor writes
        // another.
        refusalGoesTo:
          p.routeVia === "CALL_CENTRE"
            ? ("call_centre" as const)
            : p.kind === "PHARMACY" && !lapsed
              ? ("patient" as const)
              : ("doctor" as const),
    };
  });
}

async function referralCandidates(pairs: Pair<ReferralRecord>[]): Promise<Candidate[]> {
  const homes = await patientHomeAddresses(pairs.map((r) => r.record.patientId));
  return pairs.map(({ record: r, partnerId }) => ({
    sourceType: "referral" as const,
    sourceId: r.id,
    partnerId,
    reference: `REF-${r.seq}`,
    title: r.title,
    patient: { id: r.patientId, name: r.patientName, phone: r.patientPhone },
    address: homes.get(r.patientId) ?? null,
    sender: {
      kind: "referrer" as const,
      label: r.fromPartner.type === "DOCTOR" ? "الطبيب المُحيل" : "مُحيل",
      name: r.fromPartner.name,
    },
    arrivedAt: r.createdAt,
    // A cancelled order collects nothing: the table went on asking for its
    // price in cash, which no debt or settlement then recorded.
    amount: r.order?.totalAmount && r.order.status !== "CANCELLED" ? Number(r.order.totalAmount) : null,
    // Nor does one a discount brought to 0: there is no cash to confirm.
    cashDue: Boolean(
      r.order && r.order.paymentStatus !== "PAID" && r.order.status !== "CANCELLED" && !r.order.totalAmount?.isZero()
    ),
    currency: "IQD",
    status: r.status,
    touchedAt: r.updatedAt,
    linkedPrescriptions: 0,
    request: null,
    alsoOn: [],
    note: orderNote(r.order?.status) ?? (OPEN_REFERRAL.includes(r.status) && referralLapsed(r) ? "انتهت صلاحية الإحالة" : null),
    blocked:
      r.order?.status === "DELAYED"
        ? ("held" as const)
        : OPEN_REFERRAL.includes(r.status) && referralLapsed(r)
          ? ("lapsed" as const)
          : null,
    needsPharmacist: false,
    refusalGoesTo: "doctor" as const,
  }));
}

/* ----------------------------- assembling --------------------------------- */

const keyOf = (partnerId: string, type: string, id: string) => `${partnerId}:${type}:${id}`;

function stampsOf(work: IncomingWork | null): Stamps | null {
  if (!work) return null;
  return {
    receivedAt: work.receivedAt,
    preparedAt: work.preparedAt,
    sentAt: work.sentAt,
    rejectedAt: work.rejectedAt,
  };
}

/** The latest time a press was made on the work's other line, by this section. */
function pressedElsewhere(c: Candidate, at: "receivedAt" | "preparedAt" | "sentAt", work: Map<string, IncomingWork>) {
  const times = c.alsoOn.flatMap((s) => work.get(keyOf(c.partnerId, s.sourceType, s.sourceId))?.[at] ?? []);
  return times.reduce<Date | null>((last, t) => (last && last > t ? last : t), null);
}

function toRow(
  c: Candidate,
  work: IncomingWork | null,
  opts: { isAdmin: boolean; now: Date; partnerNames: Map<string, string>; work: Map<string, IncomingWork> }
): IncomingRow {
  const stamps = stampsOf(work);
  const sourceStage = c.sourceStage === undefined ? stageFromSource(c.sourceType, c.status) : c.sourceStage;
  const stage = combinedStage(stamps, sourceStage);
  const verdict = undoVerdict({
    stamps,
    source: c.sourceType,
    sourceStage,
    worked: c.worked,
    isAdmin: opts.isAdmin,
    now: opts.now,
  });
  // Shown only: the undo above reads this row's own presses, or it would offer
  // to take back one this row does not hold.
  const shownAt = (rung: "received" | "prepared" | "sent") =>
    work?.[STAMP[rung].at] ??
    (stage === "rejected" || isForward(stage, rung) ? null : pressedElsewhere(c, STAMP[rung].at, opts.work));
  // The admin may only undo. The presses are the section's own record of its
  // own work; the admin recording them on its behalf would put a name on a
  // step that person never took.
  const next = opts.isAdmin || c.blocked ? null : nextAction(stage);

  const {
    status: _status,
    sourceStage: _sourceStage,
    touchedAt: _touchedAt,
    worked: _worked,
    delivered: _delivered,
    alsoOn: _alsoOn,
    ...rest
  } = c;
  void _status;
  void _sourceStage;
  void _touchedAt;
  void _worked;
  void _delivered;
  void _alsoOn;
  // Its own «أرسلت» or «رفض» says what became of it.
  const resultMissing = Boolean(c.resultMissing && !work?.sentAt && !work?.rejectedAt);
  return {
    ...rest,
    resultMissing,
    note: c.resultMissing && !resultMissing ? null : c.note,
    key: work ? `${work.id}` : keyOf(c.partnerId, c.sourceType, c.sourceId),
    workId: work?.id ?? null,
    partnerName: opts.isAdmin ? (opts.partnerNames.get(c.partnerId) ?? null) : null,
    stage,
    receivedAt: shownAt("received"),
    preparedAt: shownAt("prepared"),
    sentAt: shownAt("sent"),
    rejectedAt: work?.rejectedAt ?? null,
    rejectReason: work?.rejectReason ?? null,
    next,
    canReject: !opts.isAdmin && c.blocked !== "held" && !c.delivered && canReject(stage, c.blocked === "lapsed"),
    undo: verdict.allowed
      ? { allowed: true, until: verdict.until, reason: null }
      : { allowed: false, until: null, reason: verdict.reason },
  };
}

/** The open (not rejected) work row for each key — the newest if several. */
async function openWork(keys: { partnerId: string; sourceType: string; sourceId: string }[]) {
  if (keys.length === 0) return new Map<string, IncomingWork>();
  const rows = await prisma.incomingWork.findMany({
    where: {
      rejectedAt: null,
      sourceId: { in: [...new Set(keys.map((k) => k.sourceId))] },
    },
    orderBy: { createdAt: "desc" },
  });
  const map = new Map<string, IncomingWork>();
  for (const w of rows) {
    const k = keyOf(w.partnerId, w.sourceType, w.sourceId);
    if (!map.has(k)) map.set(k, w);
  }
  return map;
}

async function partnerNames(ids: string[], isAdmin: boolean) {
  if (!isAdmin || ids.length === 0) return new Map<string, string>();
  const rows = await prisma.partner.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, name: true },
  });
  return new Map(rows.map((p) => [p.id, p.name]));
}

/** Every line whose presses these rows show: their own, and their other half's. */
const linesOf = (candidates: Candidate[]) =>
  candidates.flatMap((c) => [c, ...c.alsoOn.map((s) => ({ ...s, partnerId: c.partnerId }))]);

/** Platform-wide, a «section» is any partner of the three section types. */
const SECTION_PARTNER = { type: { in: [...SECTION_ROLES] } } satisfies Prisma.PartnerWhereInput;

function orderWhere(scope: Scope): Prisma.OrderWhereInput {
  if (scope.kind === "section") return { [SECTION_SLOT[scope.role]]: scope.partnerId };
  return {
    OR: [
      { assignedLabId: { not: null } },
      { assignedPharmacyId: { not: null } },
      { assignedRadiologyId: { not: null } },
    ],
  };
}

function prescriptionWhere(scope: Scope): Prisma.PrescriptionWhereInput | null {
  if (scope.kind === "admin") {
    return { OR: [{ kind: "PHARMACY", pharmacyId: { not: null } }, { kind: { not: "PHARMACY" }, recipientId: { not: null } }] };
  }
  return scope.role === "PHARMACY"
    ? { kind: "PHARMACY", pharmacyId: scope.partnerId }
    : { kind: scope.role, recipientId: scope.partnerId };
}

function referralWhere(scope: Scope): Prisma.ComplexReferralWhereInput {
  return scope.kind === "section"
    ? { toPartnerId: scope.partnerId }
    : { toPartner: SECTION_PARTNER };
}

/**
 * Open work is meant to be cleared, so everything of it is read; the cap is only
 * a guard. At 200 the oldest open rows — the ones most in need of someone — were
 * the ones cut off.
 */
export const CURRENT_LIMIT = 1000;
export const ARCHIVE_LIMIT = 500;

/**
 * «الطلبات الجارية» — work still to do. Answer #16 moves a row out of here
 * once it is sent; until then it stays, however old.
 */
async function listCurrent(scope: Scope, now: Date): Promise<IncomingRow[]> {
  const rxWhere = prescriptionWhere(scope);
  const [orders, prescriptions, referrals] = await Promise.all([
    prisma.order.findMany({
      where: {
        AND: [orderWhere(scope), { deletedAt: null, status: { notIn: ["COMPLETED", "CANCELLED"] } }],
      },
      select: ORDER_SELECT,
      orderBy: { createdAt: "desc" },
      take: CURRENT_LIMIT,
    }),
    rxWhere
      ? prisma.prescription.findMany({
          where: { AND: [rxWhere, { deletedAt: null, status: { in: ["new", "preparing", "ready"] } }] },
          select: PRESCRIPTION_SELECT,
          orderBy: { createdAt: "desc" },
          take: CURRENT_LIMIT,
        })
      : Promise.resolve([] as PrescriptionRecord[]),
    prisma.complexReferral.findMany({
      where: { AND: [referralWhere(scope), { status: { in: ["sent", "received", "in_progress"] } }] },
      select: REFERRAL_SELECT,
      orderBy: { createdAt: "desc" },
      take: CURRENT_LIMIT,
    }),
  ]);

  const orderRows = await orderCandidates(orderPairs(orders, scope));

  // A medicine-delivery order and the prescription it carries are ONE piece of
  // work for the pharmacy holding both. Listing both gave the pharmacy two
  // rows to press through for one hand-over, and two amounts' worth of
  // confusion, so the prescription folds into its order's row — which is the
  // one with an address and an amount — and pressing the order's buttons
  // moves the prescription with it.
  const heldOrders = new Set(orderRows.map((c) => keyOf(c.partnerId, "order", c.sourceId)));
  const rxRows = await prescriptionCandidates(
    prescriptions.flatMap((p) =>
      {
        const holder = holderOf(p);
        return holder && !(p.orderId && heldOrders.has(keyOf(holder, "order", p.orderId)))
          ? [{ record: p, partnerId: holder }]
          : [];
      }
    )
  );
  const refRows = await referralCandidates(referrals.map((r) => ({ record: r, partnerId: r.toPartnerId })));

  const candidates = [...orderRows, ...rxRows, ...refRows];
  const [work, names] = await Promise.all([
    openWork(linesOf(candidates)),
    partnerNames(
      candidates.map((c) => c.partnerId),
      scope.kind === "admin"
    ),
  ]);
  const opts = { isAdmin: scope.kind === "admin", now, partnerNames: names, work };

  return candidates
    .map((c) => toRow(c, work.get(keyOf(c.partnerId, c.sourceType, c.sourceId)) ?? null, opts))
    .filter((r) => OPEN_STAGES.includes(r.stage))
    .sort((a, b) => b.arrivedAt.getTime() - a.arrivedAt.getTime());
}

/**
 * «الطلبات المكتملة / الأرشيف» — answer #16: sent work leaves the running list
 * but stays on record. Rejections live here too, with their reason.
 *
 * Two ways in, because two things finish work: a press of «أرسلت» or «رفض»
 * here (an `IncomingWork` row), and the source reaching its own end on another
 * screen (a prescription dispensed from الوصفات, an order completed by
 * operations). A rejected order no longer points at the section at all — the
 * slot was cleared when it went back — so the work row is the only thing that
 * still knows the section ever had it.
 */
async function listArchive(scope: Scope, now: Date): Promise<IncomingRow[]> {
  const partnerFilter: Prisma.IncomingWorkWhereInput =
    scope.kind === "section" ? { partnerId: scope.partnerId } : {};
  const rxWhere = prescriptionWhere(scope);

  const [closedWork, doneOrders, doneRx, doneRefs] = await Promise.all([
    prisma.incomingWork.findMany({
      where: { ...partnerFilter, OR: [{ sentAt: { not: null } }, { rejectedAt: { not: null } }] },
      orderBy: { updatedAt: "desc" },
      take: ARCHIVE_LIMIT,
    }),
    prisma.order.findMany({
      where: { AND: [orderWhere(scope), { deletedAt: null, status: "COMPLETED" }] },
      select: ORDER_SELECT,
      orderBy: { updatedAt: "desc" },
      take: ARCHIVE_LIMIT,
    }),
    rxWhere
      ? prisma.prescription.findMany({
          where: { AND: [rxWhere, { deletedAt: null, status: { in: ["delivered", "returned"] } }] },
          select: PRESCRIPTION_SELECT,
          orderBy: { updatedAt: "desc" },
          take: ARCHIVE_LIMIT,
        })
      : Promise.resolve([] as PrescriptionRecord[]),
    prisma.complexReferral.findMany({
      where: { AND: [referralWhere(scope), { status: { in: ["completed", "rejected"] } }] },
      select: REFERRAL_SELECT,
      orderBy: { updatedAt: "desc" },
      take: ARCHIVE_LIMIT,
    }),
  ]);

  const idsOf = (type: IncomingSource) =>
    closedWork.filter((w) => w.sourceType === type).map((w) => w.sourceId);

  // The sources behind closed work rows, fetched by id — wherever they now point.
  const [wOrders, wRx, wRefs] = await Promise.all([
    prisma.order.findMany({ where: { id: { in: idsOf("order") } }, select: ORDER_SELECT }),
    prisma.prescription.findMany({ where: { id: { in: idsOf("prescription") } }, select: PRESCRIPTION_SELECT }),
    prisma.complexReferral.findMany({ where: { id: { in: idsOf("referral") } }, select: REFERRAL_SELECT }),
  ]);

  // One candidate per closed work row, as seen by THAT row's section.
  const pairsFor = <R extends { id: string }>(type: IncomingSource, records: R[]): Pair<R>[] => {
    const byId = new Map(records.map((r) => [r.id, r]));
    const seen = new Set<string>();
    return closedWork.flatMap((w) => {
      const record = w.sourceType === type ? byId.get(w.sourceId) : undefined;
      const k = keyOf(w.partnerId, type, w.sourceId);
      if (!record || seen.has(k)) return [];
      seen.add(k);
      return [{ record, partnerId: w.partnerId }];
    });
  };
  const fromWork = [
    ...(await orderCandidates(pairsFor("order", wOrders))),
    ...(await prescriptionCandidates(pairsFor("prescription", wRx))),
    ...(await referralCandidates(pairsFor("referral", wRefs))),
  ];
  const candidateFor = new Map(fromWork.map((c) => [keyOf(c.partnerId, c.sourceType, c.sourceId), c]));

  // Work finished elsewhere, which no press here closed.
  const sentHere = new Set(
    closedWork.filter((w) => w.sentAt).map((w) => keyOf(w.partnerId, w.sourceType, w.sourceId))
  );
  const donePairs = orderPairs(doneOrders, scope);
  const archivedOrders = new Set([...sentHere, ...donePairs.map((x) => keyOf(x.partnerId, "order", x.record.id))]);
  const finishedElsewhere = [
    ...(await orderCandidates(donePairs)),
    ...(await prescriptionCandidates(
      doneRx.flatMap((p) => {
        const holder = holderOf(p);
        // Handed over with its order, which is already a line here.
        if (holder && p.orderId && archivedOrders.has(keyOf(holder, "order", p.orderId))) return [];
        return holder ? [{ record: p, partnerId: holder }] : [];
      })
    )),
    ...(await referralCandidates(doneRefs.map((r) => ({ record: r, partnerId: r.toPartnerId })))),
  ].filter((c) => !sentHere.has(keyOf(c.partnerId, c.sourceType, c.sourceId)));

  const [open, names] = await Promise.all([
    openWork(linesOf([...fromWork, ...finishedElsewhere])),
    partnerNames(
      [...closedWork.map((w) => w.partnerId), ...finishedElsewhere.map((c) => c.partnerId)],
      scope.kind === "admin"
    ),
  ]);
  const opts = { isAdmin: scope.kind === "admin", now, partnerNames: names, work: open };

  const rows: { row: IncomingRow; at: Date }[] = [];
  const seenRejectedReferral = new Set<string>();
  for (const w of closedWork) {
    const c = candidateFor.get(keyOf(w.partnerId, w.sourceType, w.sourceId));
    if (!c) continue; // the source was hard-deleted; nothing left to show
    rows.push({ row: toRow(c, w, opts), at: w.sentAt ?? w.rejectedAt ?? w.updatedAt });
    if (w.rejectedAt && w.sourceType === "referral") {
      seenRejectedReferral.add(keyOf(w.partnerId, w.sourceType, w.sourceId));
    }
  }
  for (const c of finishedElsewhere) {
    const k = keyOf(c.partnerId, c.sourceType, c.sourceId);
    // A referral rejected HERE is already listed through its work row, with
    // the reason; its own `rejected` status would list it a second time.
    if (seenRejectedReferral.has(k)) continue;
    rows.push({ row: toRow(c, open.get(k) ?? null, opts), at: c.touchedAt });
  }

  return rows
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, ARCHIVE_LIMIT)
    .map((r) => r.row);
}

export async function listIncoming(
  identity: Identity,
  tab: "current" | "archive",
  now = new Date()
): Promise<IncomingRow[]> {
  const scope = scopeFor(identity);
  return tab === "current" ? listCurrent(scope, now) : listArchive(scope, now);
}

/* ------------------------------- actions ---------------------------------- */

const ACTION_LABEL: Record<"receive" | "prepare" | "send", string> = {
  receive: "استلمت",
  prepare: "جهزت",
  send: "أرسلت",
};

type Loaded =
  | { type: "order"; record: OrderRecord; status: string; pointsHere: boolean }
  | {
      type: "prescription";
      record: PrescriptionRecord & { doctorUserId: string };
      status: string;
      pointsHere: boolean;
    }
  | {
      type: "referral";
      record: ReferralRecord & { resultSummary: string | null; fromUserId: string | null };
      status: string;
      pointsHere: boolean;
    };

async function loadSource(
  type: IncomingSource,
  id: string,
  partnerId: string,
  role: SectionRole | null
): Promise<Loaded> {
  switch (type) {
    case "order": {
      const o = await prisma.order.findFirst({ where: { id, deletedAt: null }, select: ORDER_SELECT });
      if (!o) break;
      const slots = role ? [SECTION_SLOT[role]] : Object.values(SECTION_SLOT);
      return { type, record: o, status: o.status, pointsHere: slots.some((s) => o[s] === partnerId) };
    }
    case "prescription": {
      const p = await prisma.prescription.findFirst({
        where: { id, deletedAt: null },
        select: { ...PRESCRIPTION_SELECT, doctor: { select: { userId: true, user: { select: { name: true } } } } },
      });
      if (!p) break;
      return {
        type,
        record: { ...p, doctorUserId: p.doctor.userId },
        status: p.status,
        pointsHere: holderOf(p) === partnerId,
      };
    }
    case "referral": {
      const r = await prisma.complexReferral.findUnique({
        where: { id },
        select: {
          ...REFERRAL_SELECT,
          resultSummary: true,
          fromPartner: { select: { name: true, type: true, userId: true } },
        },
      });
      if (!r) break;
      return {
        type,
        record: { ...r, fromUserId: r.fromPartner.userId },
        status: r.status,
        pointsHere: r.toPartnerId === partnerId,
      };
    }
  }
  throw new IncomingError(404, "الطلب غير موجود");
}

/** Raised inside a transaction when a guarded write found the row had moved. */
class Raced extends Error {}

function raced(): never {
  throw new Raced();
}

export type ActInput = {
  action: IncomingAction;
  reason?: IncomingRejectReason;
  note?: string;
  /** The admin acts across sections, so must say whose work row it means. */
  partnerId?: string;
  /** #28/#38 — «أرسلت» on a billed referral confirms the patient's cash. */
  cashReceived?: boolean;
  /** «أرسلت» on a prescription: who dispensed it. */
  pharmacistName?: string;
};

/**
 * Apply one press.
 *
 * Every write is guarded on the state it was decided against (`updateMany`
 * with the old value in the `where`), so two presses landing together — the
 * same button double-tapped, or the pharmacy's own screen moving the
 * prescription at the same moment — produce one change and one 409, never two
 * stamps or a status that skipped a rung.
 */
export async function actOnIncoming(
  identity: Identity,
  type: IncomingSource,
  sourceId: string,
  input: ActInput,
  now = new Date()
): Promise<void> {
  const scope = scopeFor(identity);
  const isAdmin = scope.kind === "admin";

  if (isAdmin && input.action !== "undo") {
    throw new IncomingError(403, "الأدمن يملك التراجع فقط — بقية الأزرار للقسم نفسه");
  }
  const partnerId = scope.kind === "section" ? scope.partnerId : input.partnerId;
  if (!partnerId) throw new IncomingError(400, "حدّد القسم");
  const role = scope.kind === "section" ? scope.role : null;

  const source = await loadSource(type, sourceId, partnerId, role);

  const work = await prisma.incomingWork.findFirst({
    where: { partnerId, sourceType: type, sourceId, rejectedAt: null },
    orderBy: { createdAt: "desc" },
  });

  // Pressing on work that is not yours — or no longer yours — is the same 404
  // as work that does not exist, so ids cannot be probed. An undo is allowed
  // on work that has since moved on, but only through a row this section wrote.
  if (input.action === "undo" ? !work : !source.pointsHere) {
    throw new IncomingError(404, "الطلب غير موجود");
  }

  const stamps = stampsOf(work);
  const sourceStage =
    source.type === "order" ? orderStage(source.record, partnerId) : stageFromSource(type, source.status);
  if (sourceStage === null) throw new IncomingError(409, "لم يعد هذا الطلب قائماً — أُلغي أو سُحب");
  const stage = combinedStage(stamps, sourceStage);

  try {
    switch (input.action) {
      case "receive":
      case "prepare":
      case "send":
        await press(input.action, {
          source,
          work,
          stage,
          sourceStage,
          partnerId,
          identity,
          now,
          cashReceived: input.cashReceived,
          pharmacistName: input.pharmacistName,
        });
        return;
      case "reject":
        await reject({ source, work, stage, partnerId, identity, now, input, role: role! });
        return;
      case "undo":
        await undo({ source, work: work!, sourceStage, partnerId, isAdmin, now, identity });
        // The section's own presses are stamped on the row. The admin taking one
        // back erases a stamp, so it is the one step that needs a line elsewhere.
        if (isAdmin) {
          const partner = await prisma.partner.findUnique({ where: { id: partnerId }, select: { name: true } });
          await logAction({
            userId: identity.userId,
            action: "تراجع عن خطوة في العمل الوارد",
            entityType: "partner",
            entityId: partnerId,
            subject: partner?.name,
            details: { source: type, sourceId, step: stage },
          });
        }
        return;
    }
  } catch (error) {
    if (error instanceof Raced) {
      throw new IncomingError(409, "تغيّر هذا الطلب للتو — حدّث الصفحة وأعد المحاولة");
    }
    throw error;
  }
}

async function press(
  action: "receive" | "prepare" | "send",
  ctx: {
    source: Loaded;
    work: IncomingWork | null;
    stage: IncomingStage;
    sourceStage: IncomingStage;
    partnerId: string;
    identity: Identity;
    now: Date;
    cashReceived?: boolean;
    pharmacistName?: string;
  }
) {
  const { source, work, stage, sourceStage, partnerId, identity, now } = ctx;
  const expected = nextAction(stage);
  if (expected !== action) {
    throw new IncomingError(
      409,
      expected
        ? `الترتيب إجباري — الخطوة التالية «${ACTION_LABEL[expected]}»`
        : "لا توجد خطوة تالية لهذا الطلب"
    );
  }
  if (heldBy(source)) throw new IncomingError(409, ORDER_HELD);
  // «صالحة لمدة 30 يوماً»: refused before the work starts, on every screen. A
  // pharmacy's is refused at each step, in its own row or in the delivery order
  // that carries it, and stays open to «رفض».
  if (sourceLapsed(source, partnerId)) {
    throw new IncomingError(
      422,
      source.type === "referral"
        ? "انتهت صلاحية هذا النموذج — اطلب إصداراً جديداً من المُحيل"
        : source.type === "prescription" && isSectionRequest(source.record.kind)
          ? "انتهت صلاحية الطلب — يلزم طلب جديد من الطبيب"
          : "انتهت صلاحية الوصفة — يلزم إصدار وصفة جديدة"
    );
  }

  const target = (Object.keys(ACTION_FOR_STAGE) as (keyof typeof ACTION_FOR_STAGE)[]).find(
    (s) => ACTION_FOR_STAGE[s] === action
  )!;

  // The same signature the الوصفات screen asks for: dispensed from here, the
  // form came out with nobody's name on it.
  const pharmacistName = ctx.pharmacistName;
  if (action === "send" && dispenses(source, partnerId) && !pharmacistName) {
    throw new IncomingError(422, "اكتب اسم الصيدلي الذي صرف الوصفة");
  }
  // «أرسلت» on a doctor's lab or radiology request sends the result written for
  // it. Nothing written, nothing sent.
  if (action === "send" && source.type === "prescription" && isSectionRequest(source.record.kind)) {
    try {
      await sendRequestResult(identity, source.record.id, source.record.kind as "LAB" | "RADIOLOGY");
    } catch (error) {
      if (error instanceof ClinicalError) throw new IncomingError(error.status, error.message);
      throw error;
    }
  }
  if (action === "send" && source.type === "referral" && !source.record.resultSummary?.trim()) {
    // A referral is only complete when it says what happened (referrals route).
    // The result is written on the referrals screen, which is where decision
    // #8 puts «إرفاق النتيجة».
    throw new IncomingError(422, "اكتب نتيجة الإحالة من شاشة «الإحالات» قبل «أرسلت»");
  }
  if (action === "send" && source.type !== "prescription") await assertResultSent(source, partnerId);
  // #28 — «أرسلت» on a section's referral completes its order: it
  // needs a price and the cash confirmed, checked before anything moves.
  if (action === "send" && source.type === "referral") {
    try {
      await checkReferralCompletion(source.record.id, ctx.cashReceived === true);
    } catch (error) {
      if (error instanceof ReferralBillingError) throw new IncomingError(error.status as 422, error.message);
      throw error;
    }
  }

  const stamp = STAMP[target];
  const made = await prisma.$transaction(async (tx) => {
    if (work) {
      const n = await tx.incomingWork.updateMany({
        where: { id: work.id, rejectedAt: null, [stamp.at]: null },
        data: { [stamp.at]: now, [stamp.by]: identity.userId },
      });
      if (n.count === 0) raced();
    } else {
      // An order has no status of its own to guard on here, and the table no
      // unique key: two first presses together each wrote a row.
      await claimFirstPress(tx, source, partnerId);
      await tx.incomingWork.create({
        data: {
          partnerId,
          sourceType: source.type,
          sourceId: source.record.id,
          [stamp.at]: now,
          [stamp.by]: identity.userId,
        },
      });
    }
    const opened = isForward(sourceStage, target) ? await syncForward(tx, source, target, partnerId, identity, now, pharmacistName) : null;
    // An order's own status is not moved: its ladder is the nurse's and the
    // call centre's, and «أرسلت» deliberately does not complete it. But the
    // prescription it carries is the pharmacy's to move.
    if (source.type === "order") {
      await syncLinkedPrescriptions(tx, source.record, partnerId, target, identity, now, pharmacistName);
    }
    return opened;
  });
  // Priced and announced after the commit: neither may hold up the section.
  await announceRequestOrder(made);

  // The patient hears that the medicine is ready, and that it was handed over,
  // whichever of the pharmacy's two screens recorded it. Not «جاهزة» for one the
  // driver brought them already.
  if (target !== "received" && !(source.type === "prescription" && handedOver(source.record))) {
    const ids =
      source.type === "prescription"
        ? [source.record.id]
        : source.type === "order"
          ? source.record.prescriptions.filter((p) => p.pharmacyId === partnerId).map((p) => p.id)
          : [];
    await dispensingNotice(ids, PRESCRIPTION_STATUS_AT[target]);
  }

  // #28 — after the commit: price the order «استلمت» opened, and on «أرسلت»
  // complete it (cash recorded, shares paid).
  if (source.type === "referral") {
    const ref = await prisma.complexReferral.findUnique({ where: { id: source.record.id }, select: { orderId: true } });
    if (ref?.orderId) {
      const order = await prisma.order.findUnique({ where: { id: ref.orderId }, select: { totalAmount: true } });
      // It tells the patient too, once: they booked nothing, and the order came
      // from their doctor's referral.
      if (order && order.totalAmount === null) await priceReferralOrder(ref.orderId);
      if (target === "sent") await completeReferralOrder(source.record.id, identity.userId);
    }
  }
}

/**
 * One first press at a time on a piece of work, held to the end of the
 * transaction: whoever comes second finds the row, or the slot emptied by a
 * refusal, and is told to look again.
 */
async function claimFirstPress(tx: Prisma.TransactionClient, source: Loaded, partnerId: string) {
  const id = source.record.id;
  await lockWork(tx, partnerId, source.type, id);
  const taken = await tx.incomingWork.count({
    where: { partnerId, sourceType: source.type, sourceId: id, rejectedAt: null },
  });
  if (taken > 0) raced();
  // A refusal leaves a request «new», only addressed to nobody: taken up in the
  // same moment, it opened a priced order for a section that had refused it.
  const still =
    source.type === "order"
      ? await tx.order.count({
          where: {
            id,
            // The patient may have cancelled while this press waited its turn.
            status: { not: "CANCELLED" },
            OR: [{ assignedLabId: partnerId }, { assignedPharmacyId: partnerId }, { assignedRadiologyId: partnerId }],
          },
        })
      : source.type === "prescription"
        ? await tx.prescription.count({ where: { id, OR: [{ pharmacyId: partnerId }, { recipientId: partnerId }] } })
        : await tx.complexReferral.count({ where: { id, toPartnerId: partnerId } });
  if (still === 0) raced();
}

/** Does «أرسلت» here hand over a prescription not handed over yet? */
const dispenses = (source: Loaded, partnerId: string) =>
  source.type === "prescription"
    ? source.record.kind === "PHARMACY" && source.status !== PRESCRIPTION_STATUS_AT.sent
    : source.type === "order" &&
      source.record.prescriptions.some((p) => p.pharmacyId === partnerId && p.status !== PRESCRIPTION_STATUS_AT.sent);

/**
 * A medicine is not the visit it was written at: that order on hold does not
 * stop the pharmacy. Its own delivery order does, and arrives as an «order».
 */
const heldBy = (source: Loaded) =>
  source.type === "order"
    ? source.status === "DELAYED"
    : (source.type === "referral" || isSectionRequest(source.record.kind)) && source.record.order?.status === "DELAYED";

/** Samples and studies registered on this order that have not left the section. */
const unsentWork = (orderId: string, partnerId: string) =>
  Promise.all([
    prisma.labSample.count({ where: { orderId, labId: partnerId, deletedAt: null, status: { notIn: [...LAB_SENT] } } }),
    prisma.radiologyRequest.count({
      where: { orderId, centerId: partnerId, deletedAt: null, status: { notIn: [...RADIOLOGY_SENT] } },
    }),
  ]);

/**
 * «أرسلت» while the sample it was drawn for still waits: the work left the
 * table, and the patient's «نتائجي» read «استُلمت العينة» for good.
 */
export async function unsentWorkReason(orderId: string | null, partnerId: string): Promise<string | null> {
  if (!orderId) return null;
  const [samples, studies] = await unsentWork(orderId, partnerId);
  if (samples > 0) return "على هذا الطلب عينة لم تُرسل نتيجتها — أكملها من شاشة «العينات» قبل «أرسلت»";
  if (studies > 0) return "على هذا الطلب فحص لم يُرسل تقريره — أكمله من شاشة «طلبات الأشعة» قبل «أرسلت»";
  return null;
}

async function assertResultSent(source: Loaded, partnerId: string) {
  const orderId =
    source.type === "order"
      ? source.record.id
      : ((await prisma.complexReferral.findUnique({ where: { id: source.record.id }, select: { orderId: true } }))?.orderId ??
        null);
  const why = (await unsentWorkReason(orderId, partnerId)) ?? (source.type === "order" ? noResultReason(source.record, partnerId) : null);
  if (why) throw new IncomingError(422, why);
}

/**
 * A patient who booked a test is owed its result: with no sample registered,
 * nothing was unsent and «أرسلت» closed the work empty. A home blood draw is
 * sold as the draw itself, and a referral is answered by its written result.
 */
function noResultReason(o: OrderRecord, partnerId: string): string | null {
  if (!owesResult(o, partnerId) || workOn(o, partnerId).some((sent) => sent)) return null;
  return o.assignedLabId === partnerId
    ? "سجّل العينة وأرسل نتيجتها من شاشة «العينات» قبل «أرسلت»"
    : "سجّل الفحص وأرسل تقريره من شاشة «طلبات الأشعة» قبل «أرسلت»";
}

async function syncForward(
  tx: Prisma.TransactionClient,
  source: Loaded,
  target: "received" | "prepared" | "sent",
  partnerId: string,
  identity: Identity,
  now: Date,
  pharmacistName?: string
): Promise<RequestOrder | null> {
  if (source.type === "prescription") {
    const n = await tx.prescription.updateMany({
      where: { id: source.record.id, status: source.status },
      data: {
        status: PRESCRIPTION_STATUS_AT[target],
        // Dispensing is a pharmacy's act; a lab sending its result is not.
        ...(target === "sent" && source.record.kind === "PHARMACY"
          ? { dispensedAt: now, dispensedById: identity.userId, pharmacistName }
          : {}),
      },
    });
    if (n.count === 0) raced();
    // A lab or radiology request is billed like a referral: one order, on the
    // press that takes it up. Null for a pharmacy's prescription.
    return target === "received" ? openRequestOrder(tx, source.record.id, identity.userId) : null;
  }
  if (source.type === "referral") {
    const next = REFERRAL_STATUS_AT[target];
    const n = await tx.complexReferral.updateMany({
      where: { id: source.record.id, status: source.status },
      data: {
        status: next,
        ...(target === "sent" ? { respondedAt: now, respondedById: identity.userId } : {}),
      },
    });
    if (n.count === 0) raced();
    // #28 — the lab or radiology centre taking it up opens its order.
    if (source.status === "sent") await openReferralOrder(tx, source.record.id, identity.userId);
    await tx.referralEvent.create({
      data: { referralId: source.record.id, status: next, byUserId: identity.userId },
    });
    await notifyReferralSender(tx, source.record, partnerId, labelOf(REFERRAL_STATUS_LABELS, next));
  }
  return null;
}

/** Move the prescriptions an order carries along with it — forward only. */
async function syncLinkedPrescriptions(
  tx: Prisma.TransactionClient,
  order: OrderRecord,
  partnerId: string,
  target: "received" | "prepared" | "sent",
  identity: Identity,
  now: Date,
  pharmacistName?: string
) {
  const ids = order.prescriptions.filter((p) => p.pharmacyId === partnerId).map((p) => p.id);
  if (ids.length === 0) return;
  // Only those still BEHIND the target: one dispensed on the الوصفات screen
  // already stays where it is.
  const behind = (Object.entries(PRESCRIPTION_STATUS_AT) as [keyof typeof PRESCRIPTION_STATUS_AT, string][])
    .filter(([stage]) => isForward(stage, target))
    .map(([, status]) => status);
  await tx.prescription.updateMany({
    where: { id: { in: ids }, status: { in: behind } },
    data: {
      status: PRESCRIPTION_STATUS_AT[target],
      ...(target === "sent" ? { dispensedAt: now, dispensedById: identity.userId, pharmacistName } : {}),
    },
  });
}

async function notifyReferralSender(
  tx: Prisma.TransactionClient,
  referral: ReferralRecord & { fromUserId: string | null },
  partnerId: string,
  what: string,
  title = "تحديث على إحالة"
) {
  if (!referral.fromUserId) return;
  const me = await tx.partner.findUnique({ where: { id: partnerId }, select: { name: true } });
  await tx.notification.create({
    data: {
      userId: referral.fromUserId,
      title,
      body: `${me?.name ?? "القسم"} — ${referral.patientName}: ${what}`,
      type: "referral_update",
    },
  });
}

/** Past its date it goes to nobody else: only the doctor can write another. */
const lapsedBody = (kind: string) =>
  kind === "PHARMACY" ? "انتهت صلاحيتها، وتلزم وصفة جديدة من طبيبك" : "انتهت صلاحيته، ويلزم طلب جديد من طبيبك";

/** What the patient reads when a section turns their doctor's request down. */
const PATIENT_REFUSAL_TITLES: Record<string, string> = {
  PHARMACY: "اعتذرت الصيدلية عن وصفتك",
  LAB: "اعتذر المختبر عن طلب تحاليلك",
  RADIOLOGY: "اعتذر مركز الأشعة عن طلبك",
};

async function reject(ctx: {
  source: Loaded;
  work: IncomingWork | null;
  stage: IncomingStage;
  partnerId: string;
  identity: Identity;
  now: Date;
  input: ActInput;
  role: SectionRole;
}) {
  const { source, work, stage, partnerId, identity, now, input, role } = ctx;
  const lapsed = sourceLapsed(source, partnerId);
  if (!canReject(stage, lapsed)) {
    throw new IncomingError(409, "الرفض متاح للطلب الجديد فقط — قبل «استلمت»");
  }
  if (source.type === "prescription" && handedOver(source.record)) {
    throw new IncomingError(409, "سُلّم دواء هذه الوصفة للمريض — سجّل صرفها بدل رفضها");
  }
  if (heldBy(source)) throw new IncomingError(409, ORDER_HELD);
  if (!input.reason) throw new IncomingError(400, "اختر سبب الرفض");
  const note = input.note?.trim() || null;
  if (input.reason === "other" && !note) throw new IncomingError(400, "اكتب سبب الرفض");
  const reasonText = [INCOMING_REJECT_REASON_LABELS[input.reason], note].filter(Boolean).join(" — ");

  let withdrawn = null as string | null;
  const orderId = await prisma.$transaction(async (tx) => {
    const closing = { rejectedAt: now, rejectedById: identity.userId, rejectReason: reasonText };
    if (work) {
      const n = await tx.incomingWork.updateMany({
        where: { id: work.id, rejectedAt: null, receivedAt: work.receivedAt, preparedAt: work.preparedAt, sentAt: null },
        data: closing,
      });
      if (n.count === 0) raced();
    } else {
      await claimFirstPress(tx, source, partnerId);
      await tx.incomingWork.create({
        data: { partnerId, sourceType: source.type, sourceId: source.record.id, ...closing },
      });
    }

    switch (source.type) {
      case "order": {
        // «يعود الطلب لمركز الاتصال لتوجيهه لجهة أخرى». Clearing the slot is
        // what returns it: the dispatch board lists ACCEPTED and ASSIGNED
        // orders. If nobody else holds a part of it, ASSIGNED would now be a
        // lie — it goes back to ACCEPTED, awaiting a provider. An order that
        // still has (say) its nurse keeps its status.
        const slot = SECTION_SLOT[role];
        // A sample registered since the row was read is work taken up.
        const on = { orderId: source.record.id, deletedAt: null };
        const samples = await tx.labSample.count({ where: { ...on, labId: partnerId } });
        const studies = await tx.radiologyRequest.count({ where: { ...on, centerId: partnerId } });
        if (samples + studies > 0) raced();
        const n = await tx.order.updateMany({
          where: { id: source.record.id, [slot]: partnerId },
          data: { [slot]: null },
        });
        if (n.count === 0) raced();
        await backToDispatch(tx, source.record.id);
        // The prescription folded into this row goes back with it: left behind,
        // the pharmacy that had just refused found it again as new work. Refused
        // for its date, it goes back however far it had been prepared.
        const carried = {
          orderId: source.record.id,
          pharmacyId: partnerId,
          status: { in: lapsed ? OPEN_PRESCRIPTION : ["new"] },
          routeVia: "CALL_CENTRE",
        };
        if (lapsed) {
          const ids = (await tx.prescription.findMany({ where: carried, select: { id: true } })).map((p) => p.id);
          await tx.incomingWork.deleteMany({
            where: { partnerId, sourceType: "prescription", sourceId: { in: ids }, rejectedAt: null },
          });
          const me = await tx.partner.findUnique({ where: { id: partnerId }, select: { name: true } });
          await tx.notification.create({
            data: {
              userId: source.record.patientId,
              title: PATIENT_REFUSAL_TITLES.PHARMACY,
              body: `${me?.name ?? "الصيدلية"} — ${lapsedBody("PHARMACY")}`,
              type: "prescription_update",
            },
          });
        }
        await tx.prescription.updateMany({
          where: carried,
          data: { status: "new", pharmacyId: null, routedAt: null, routedById: null },
        });
        return source.record.id;
      }
      case "prescription": {
        const isPharmacy = source.record.kind === "PHARMACY";
        // The call centre placed it, so it goes back there to place elsewhere:
        // left with `routedAt` set, it was in nobody's queue at all.
        const ownWhere = isPharmacy
          ? { id: source.record.id, pharmacyId: partnerId, status: source.status }
          : { id: source.record.id, recipientId: partnerId, status: source.status };
        // Its order cannot stay with a section that refused it.
        const released = await releaseOrderOf(tx, source.record, partnerId);
        const sentBy = (await tx.prescription.findUnique({ where: { id: source.record.id }, select: { routedById: true } }))
          ?.routedById;
        const back = await tx.prescription.updateMany({
          where: { ...ownWhere, routeVia: "CALL_CENTRE" },
          data: { ...(isPharmacy ? { pharmacyId: null } : { recipientId: null }), status: "new", routedAt: null, routedById: null },
        });
        if (back.count > 0) {
          const me = await tx.partner.findUnique({ where: { id: partnerId }, select: { name: true } });
          // They were told «وُجّه إلى …»; the order's own refusal goes to the
          // employee alone.
          await tx.notification.create({
            data: {
              userId: source.record.patientId,
              title: PATIENT_REFUSAL_TITLES[source.record.kind] ?? "اعتذر القسم عن طلبك",
              body: `${me?.name ?? "القسم"} — ${lapsed ? lapsedBody(source.record.kind) : "يختار مركز الاتصال جهة أخرى"}`,
              type: "prescription_update",
            },
          });
          // No order carries this news to the employee who placed it.
          if (!released && sentBy) {
            await tx.notification.create({
              data: {
                userId: sentBy,
                title: `رُفض ${PRESCRIPTION_KIND_TITLES[source.record.kind as PrescriptionKind] ?? "طلب"} — ${lapsed ? "انتهت صلاحيته" : "وجّهه لجهة أخرى"}`,
                body: `${me?.name ?? "القسم"} — ${reasonText}`,
                type: "prescription_update",
              },
            });
          }
          return released;
        }
        // Otherwise back to the doctor. A prescription with no pharmacy on it is, by
        // answer #24, one the patient picks a pharmacy for — so it is handed to
        // the patient too. A lab or radiology request has no such fallback: it
        // waits for the doctor, who can cancel it and send it elsewhere.
        const n = await tx.prescription.updateMany({
          where: ownWhere,
          data: { status: "new", ...(isPharmacy ? { pharmacyId: null, routeVia: "PATIENT" } : { recipientId: null }) },
        });
        if (n.count === 0) raced();
        const me = await tx.partner.findUnique({ where: { id: partnerId }, select: { name: true } });
        await tx.notification.create({
          data: {
            userId: source.record.doctorUserId,
            title: isPharmacy ? "رُفضت وصفة" : `رُفض ${PRESCRIPTION_KIND_TITLES[source.record.kind as PrescriptionKind] ?? "طلب"}`,
            body: `${me?.name ?? "الصيدلية"} — ${reasonText}`,
            type: "prescription_update",
          },
        });
        // The choice is the patient's again, and only their screen said so.
        if (isPharmacy) {
          await tx.notification.create({
            data: {
              userId: source.record.patientId,
              title: PATIENT_REFUSAL_TITLES.PHARMACY,
              body: lapsed
                ? `${me?.name ?? "الصيدلية"} — ${lapsedBody("PHARMACY")}`
                : "اختر صيدلية أخرى من «وصفاتي» أو اطلب التوصيل",
              type: "prescription_update",
            },
          });
        } else {
          // They were told which lab the request went to, then nothing.
          await tx.notification.create({
            data: {
              userId: source.record.patientId,
              title: PATIENT_REFUSAL_TITLES[source.record.kind] ?? "اعتذر القسم عن طلبك",
              body: `${me?.name ?? "القسم"} — ${lapsed ? lapsedBody(source.record.kind) : "أُبلغ طبيبك ليختار جهة أخرى"}`,
              type: "prescription_update",
            },
          });
        }
        return released;
      }
      case "referral": {
        // The order «استلمت» opened goes with it, as on an undo.
        const taken = await withdrawReferralOrder(tx, source.record.id);
        if (!taken.ok) throw new IncomingError(409, taken.reason);
        withdrawn = taken.orderId;
        const n = await tx.complexReferral.updateMany({
          where: { id: source.record.id, toPartnerId: partnerId, status: source.status },
          data: { status: "rejected" },
        });
        if (n.count === 0) raced();
        await tx.referralEvent.create({
          data: { referralId: source.record.id, status: "rejected", byUserId: identity.userId, note: reasonText },
        });
        await notifyReferralSender(tx, source.record, partnerId, `رُفضت — ${reasonText}`, "رُفضت إحالة");
        return null;
      }
    }
  });
  if (orderId) await announceRefusal(orderId, partnerId, reasonText, lapsed);
  await announceWithdrawal(withdrawn, "انتهت صلاحية الإحالة، وتلزم إحالة جديدة من طبيبك");
}

async function undo(ctx: {
  source: Loaded;
  work: IncomingWork;
  sourceStage: IncomingStage;
  partnerId: string;
  isAdmin: boolean;
  now: Date;
  identity: Identity;
}) {
  const { source, work, sourceStage, partnerId, isAdmin, now, identity } = ctx;
  const verdict = undoVerdict({
    stamps: stampsOf(work),
    source: source.type,
    sourceStage,
    worked: source.type === "order" && workOn(source.record, partnerId).length > 0,
    isAdmin,
    now,
  });
  if (!verdict.allowed) throw new IncomingError(403, verdict.reason);

  const step = verdict.stage;
  const stamp = STAMP[step];
  const back = previousStage(step);

  const withdrawn = await prisma.$transaction(async (tx) => {
    let orderId: string | null = null;
    // Back to «جديد» means no press at all — and «جديد» is the absence of a
    // row, so the row goes rather than lingering with every stamp empty.
    const guard = { id: work.id, rejectedAt: null, [stamp.at]: work[stamp.at] };
    const n =
      back === "new"
        ? await tx.incomingWork.deleteMany({ where: guard })
        : await tx.incomingWork.updateMany({ where: guard, data: { [stamp.at]: null, [stamp.by]: null } });
    if (n.count === 0) raced();

    // Put the source back only if it is still where THIS press put it. If the
    // pharmacy has moved it on from its own screen since, that move stands.
    if (source.type === "prescription" && source.status === PRESCRIPTION_STATUS_AT[step]) {
      // Back to «جديد»: the order «استلمت» opened goes with it.
      if (back === "new" && isSectionRequest(source.record.kind)) {
        const taken = await withdrawReceipt(tx, source.record.id, identity.userId);
        if (!taken.ok) throw new IncomingError(409, taken.reason);
        orderId = taken.orderId;
      }
      await tx.prescription.updateMany({
        where: { id: source.record.id, status: source.status },
        data: {
          status: PRESCRIPTION_STATUS_AT[back],
          ...(step === "sent" ? { dispensedAt: null, dispensedById: null } : {}),
        },
      });
    }
    if (source.type === "order") {
      const ids = source.record.prescriptions.filter((p) => p.pharmacyId === partnerId).map((p) => p.id);
      if (ids.length > 0) {
        await tx.prescription.updateMany({
          where: { id: { in: ids }, status: PRESCRIPTION_STATUS_AT[step] },
          data: {
            status: PRESCRIPTION_STATUS_AT[back],
            ...(step === "sent" ? { dispensedAt: null, dispensedById: null } : {}),
          },
        });
      }
    }
    if (source.type === "referral" && source.status === REFERRAL_STATUS_AT[step]) {
      // #28 — a billed referral's «أرسلت» recorded the cash and paid the
      // shares; that is a finance correction, not a five-minute undo.
      const ref = await tx.complexReferral.findUnique({
        where: { id: source.record.id },
        select: { order: { select: { status: true } } },
      });
      if (ref?.order?.status === "COMPLETED") {
        throw new IncomingError(409, "سُجّل التحصيل والتسوية لهذه الإحالة — لا يمكن التراجع، تواصل مع الإدارة");
      }
      const prev = REFERRAL_STATUS_AT[back];
      // Back to «جديد»: the order «استلمت» opened goes with it.
      if (prev === "sent") {
        const linked = await tx.complexReferral.findUnique({ where: { id: source.record.id }, select: { orderId: true } });
        if (linked?.orderId) {
          const on = { orderId: linked.orderId, deletedAt: null };
          if ((await tx.labSample.count({ where: on })) + (await tx.radiologyRequest.count({ where: on })) > 0) {
            throw new IncomingError(409, "سُجّل عمل على هذه الإحالة (عينة أو فحص) — لا يمكن التراجع عن استلامها");
          }
          // One already cancelled leaves nothing to take back.
          if (source.record.order?.status !== "CANCELLED") {
            const taken = await withdrawReferralOrder(tx, source.record.id);
            if (!taken.ok) throw new IncomingError(409, taken.reason);
            orderId = taken.orderId;
          }
        }
      }
      await tx.complexReferral.updateMany({
        where: { id: source.record.id, status: source.status },
        data: { status: prev },
      });
      // The track keeps both moves. Erasing the first would make the doctor's
      // timeline disagree with the notification they already received.
      await tx.referralEvent.create({
        data: {
          referralId: source.record.id,
          status: prev,
          byUserId: identity.userId,
          note: "تراجع عن خطوة سُجّلت بالخطأ",
        },
      });
    }
    return orderId;
  });
  await announceWithdrawal(withdrawn, "تراجع القسم عن استلامه");
}
