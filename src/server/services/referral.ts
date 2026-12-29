import { liveComplex } from "./complex-membership";
import { isBilledRecipient } from "./referral-rules";
import type { Prisma } from "@prisma/client";
import {
  parseClinical,
  referralNumber,
  type ReferralKind,
} from "./referral-forms";
import { prisma } from "@/lib/prisma";
import type { Identity } from "@/lib/api-auth";
import { paperLapsed } from "@/lib/clinical-stages";
import { isPlatformRole } from "@/lib/roles";
import { documentVerifyCode, documentVerifyUrl } from "@/lib/document-verify";

export * from "./referral-rules";
export * from "./referral-forms";

/**
 * Referral within a medical complex — the rules, in one place.
 *
 * "A doctor in a complex sends the patient's case to THE complex's pharmacy or
 * lab, and they reply with the result." Three facts decide every request here:
 *
 *   1. WHICH complex the caller belongs to — never taken from the request.
 *   2. WHETHER the other party is in that same complex.
 *   3. WHETHER the caller genuinely holds the patient being named — by an
 *      order, an appointment, or a referral they are party to.
 *
 * (3) is the one that is easy to skip and expensive to skip. A referral carries
 * a patient's name and phone, so without it any partner could name any user id
 * and read back contact details for a stranger — a lookup oracle over the whole
 * patient table, dressed as a clinical form.
 */

/* ------------------------------- membership ------------------------------- */

export type ComplexContext = {
  /** The caller's own Partner row — who a referral is from, or to. */
  partnerId: string;
  complexId: string;
  complexName: string;
  /** True when the caller IS the complex, rather than a member of one. */
  isOwner: boolean;
};

/**
 * Which complex the caller can refer within, resolved from the session.
 *
 * Two ways to belong: as a member (`Partner.complexId`) or as the complex
 * itself (`MedicalComplex.partnerId` — a complex is a Partner too). The owner is
 * included deliberately; a complex's own reception desk routes patients exactly
 * as its doctors do.
 *
 * Returns null for a partner in no complex, and for platform roles — SUPER_ADMIN
 * has no complex of their own, and referral is a member-to-member act, not an
 * administrative one.
 */
export async function complexContextFor(identity: Identity): Promise<ComplexContext | null> {
  if (isPlatformRole(identity.role) || !identity.partnerId) return null;

  // A PATIENT never has a referral context, even holding a partnerId.
  //
  // `auth.ts` sets `token.partnerId` from the user's Partner link with no
  // condition on role, and both `PUT /api/users/[id]/role` and
  // `POST /api/partners` can leave a User at `role: PATIENT` with that link
  // live. Such an account would otherwise resolve a real complex here, and
  // `referralScopeFor` would hand it the from/to clause — partner scope
  // standing in for a role check it was never meant to make.
  //
  // Closed here rather than at each caller so no future reader of a referral
  // has to remember: the API routes already gate on ROLES.STAFF, but the
  // printed document is served outside that wrapper.
  if (identity.role === "PATIENT") return null;

  const partner = await prisma.partner.findFirst({
    where: { id: identity.partnerId, deletedAt: null },
    select: {
      id: true,
      complex: { select: { id: true, name: true } },
      ownedComplex: { select: { id: true, name: true, deletedAt: true } },
    },
  });
  if (!partner) return null;

  // Owning wins over membership. A complex cannot sit inside another complex —
  // the members endpoint refuses it — so in practice only one is ever set.
  // A closed complex keeps its row for its referrals; nobody refers inside it.
  const owned = liveComplex(partner.ownedComplex);
  const complex = owned ?? partner.complex;
  if (!complex) return null;

  return {
    partnerId: partner.id,
    complexId: complex.id,
    complexName: complex.name,
    isOwner: owned !== null,
  };
}

/**
 * Who the caller is on a referral ALREADY WRITTEN, or null when they can be on
 * none.
 *
 * Their own partner id, whatever complex they are in now. Membership decides
 * who may write a referral; it must not take back the ones already written —
 * a lab taken out of the complex with a blood sample in its hands could no
 * longer send the result, and the doctor could no longer read past ones.
 *
 * Never a patient, even one whose account still carries a partner link, nor a
 * driver: a referral is a clinical paper.
 */
export function referralPartyOf(identity: Identity): string | null {
  if (isPlatformRole(identity.role) || identity.role === "PATIENT" || identity.role === "DRIVER") return null;
  return identity.partnerId;
}

/** Everyone the caller may refer to: the complex's other members, plus its owner. */
export async function eligibleRecipients(ctx: ComplexContext) {
  const [members, complex] = await Promise.all([
    prisma.partner.findMany({
      // A suspended partner cannot be sent anyone: nobody would be there to receive them.
      where: { complexId: ctx.complexId, deletedAt: null, status: "ACTIVE", id: { not: ctx.partnerId } },
      select: { id: true, name: true, type: true, phone: true },
      orderBy: [{ type: "asc" }, { name: "asc" }],
    }),
    // The complex's own Partner row, so a member can refer back to reception.
    prisma.medicalComplex.findUnique({
      where: { id: ctx.complexId },
      select: { partner: { select: { id: true, name: true, type: true, phone: true, status: true, deletedAt: true } } },
    }),
  ]);

  const owner = complex?.partner;
  const open = owner && owner.id !== ctx.partnerId && owner.status === "ACTIVE" && !owner.deletedAt;
  const all = open
    ? [{ id: owner.id, name: owner.name, type: owner.type, phone: owner.phone }, ...members]
    : members;

  // Deduplicate: the owner could also appear via `complexId` on bad legacy data.
  const seen = new Set<string>();
  return all.filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));
}

/** Is this partner someone the caller may send a referral to? */
export async function isEligibleRecipient(
  ctx: ComplexContext,
  partnerId: string
): Promise<boolean> {
  if (partnerId === ctx.partnerId) return false;
  const recipients = await eligibleRecipients(ctx);
  return recipients.some((p) => p.id === partnerId);
}

/* --------------------------------- patient -------------------------------- */

/**
 * Which patients this caller may name in a referral.
 *
 * Delegates to `patient-access`, which owns the care-relationship rule so that
 * the referral form, "مرضاي" and the medical file cannot drift apart on who
 * counts as your patient. Re-exported here because the referral routes read
 * everything about referrals from this module.
 */
export { resolvePatientForCaller as resolveReferablePatient } from "./patient-access";

/* --------------------------------- reading -------------------------------- */

/** The join every referral view needs: who sent it, who received it. */
export const REFERRAL_INCLUDE = {
  // The parties, and the details the printed form puts under their names:
  // specialty, licence number and facility for a doctor.
  fromPartner: {
    select: {
      id: true, name: true, type: true, phone: true, address: true,
      user: {
        select: {
          doctorProfile: {
            select: { licenseNumber: true, specialty: { select: { name: true } } },
          },
        },
      },
    },
  },
  toPartner: {
    select: {
      id: true, name: true, type: true, phone: true, address: true,
      user: {
        select: {
          doctorProfile: {
            select: { licenseNumber: true, specialty: { select: { name: true } } },
          },
        },
      },
    },
  },
  complex: { select: { id: true, name: true } },
  // Read for `cashDue`; the order itself is not sent.
  order: { select: { status: true, paymentStatus: true, totalAmount: true } },
  // The five-stage track the client's form draws, each step with its own time.
  events: {
    select: { id: true, status: true, at: true, byUserId: true, note: true },
    orderBy: { at: "asc" },
  },
  // إعادة الإحالة — the chain, one link in each direction.
  //
  // IDENTITY ONLY. Not the parent's `resultSummary`, `clinical`, description or
  // attachments — and that restraint is the point: the recipient of a
  // re-referral is NOT a party to its parent, so `referralScopeFor` gives them
  // no right to read it. Selecting the parent's result here would have handed a
  // pharmacy the lab's full report as a side effect of the join, quietly
  // widening a rule the rest of this module enforces deliberately.
  //
  // The re-referral form does not need it either: it is opened from a row in
  // the sender's OWN list, so it reads that referral's result directly, from a
  // document they are genuinely party to.
  parent: {
    select: {
      id: true, kind: true, seq: true, createdAt: true, status: true,
      fromPartner: { select: { id: true, name: true, type: true } },
      toPartner: { select: { id: true, name: true, type: true } },
    },
  },
  // The parties are selected so `decorateReferral` can drop the children the
  // viewer is not entitled to see — a child is a separate document with its own
  // two parties, and the recipient of THIS referral is not automatically one of
  // them. Without that filter, a lab that ran a test would learn that the
  // doctor afterwards sent the patient to a particular pharmacy: downstream
  // care it has no part in.
  children: {
    select: {
      id: true, kind: true, seq: true, createdAt: true, status: true,
      fromPartnerId: true, toPartnerId: true,
      toPartner: { select: { id: true, name: true, type: true } },
    },
    orderBy: { createdAt: "asc" },
  },
} as const satisfies Prisma.ComplexReferralInclude;

/**
 * Which side of a referral the caller is on.
 *
 * ONE vocabulary, because the same key on the same resource must not mean
 * different things on different endpoints. The list emitted
 * `incoming|outgoing|observed` while the detail and the reply emitted
 * `recipient|sender|observer` — two disjoint sets under one name, so a typed
 * client that decoded the list and then opened a row failed on a non-optional
 * enum, and a `direction === "outgoing"` guard on the withdraw button rendered
 * an actionless screen.
 */
export type ReferralDirection = "incoming" | "outgoing" | "observed";

export type ReferralActor = "recipient" | "sender" | "observer";

export function directionFor(actor: ReferralActor): ReferralDirection {
  if (actor === "recipient") return "incoming";
  if (actor === "sender") return "outgoing";
  return "observed";
}

/**
 * Everything the printed document needs, computed rather than stored.
 *
 * `referenceNumber`, the verification code and the patient's number and age are
 * derived from the sequence, the identity and the date of birth — one source of
 * truth, and no column that can drift out of step with the row it describes.
 */
export function decorateReferral<
  T extends {
    id: string;
    kind: ReferralKind;
    seq: number;
    createdAt: Date;
    clinical: Prisma.JsonValue;
    expiresAt: Date | null;
    status: string;
    order: { status: string; paymentStatus: string; totalAmount: Prisma.Decimal | null } | null;
    toPartner: { type: string };
    events: { status: string; note: string | null }[];
  },
  P extends ChainLink,
  C extends ChainLinkWithParties,
>(
  // The chain is REQUIRED, not optional. Every caller reads with
  // `REFERRAL_INCLUDE`, and making it optional meant a row without it decorated
  // to `parent: null, children: []` — "this document begins and ends a chain",
  // which is a claim, not an absence. A compile error is the right answer.
  row: T & { parent: P | null; children: C[] },
  viewerPartnerId?: string | null
) {
  const referenceNumber = referralNumber(row.kind, row.seq, row.createdAt);
  // Taken out before the rest is spread, so the type says what is sent.
  const { clinical, parent, children, order, ...rest } = row;
  // A child is its own document with its own two parties. Platform roles
  // (no partner) see the whole chain, as they do everywhere else.
  const seen = children.filter(
    (child) =>
      !viewerPartnerId || child.fromPartnerId === viewerPartnerId || child.toPartnerId === viewerPartnerId
  );

  return {
    ...rest,
    // «أُعيدت الإحالة» names where the patient was sent next. Hidden from the
    // list of children and written in this note, it was not hidden at all.
    events:
      seen.length < children.length
        ? rest.events.map((e): T["events"][number] => (e.status === "re_referred" ? { ...e, note: null } : e))
        : rest.events,
    referenceNumber,
    /**
     * The QR's payload — what a phone camera opens to check this document.
     *
     * Null rather than thrown when the signing secret is missing or too short.
     * This function is on the read path of EVERY referral endpoint, so letting
     * it throw would turn one misconfigured environment variable into a 500 on
     * the whole worklist — a printing concern taking down clinical data.
     */
    verifyUrl: safeVerifyUrl(row, referenceNumber),
    clinical: parseClinical(row.kind, clinical),
    /**
     * Finishing it collects the price in cash, and must say so
     * (`cashReceived`). Not when its order was cancelled, already paid or
     * comes to nothing; one still «sent» has no order yet, and opens it by
     * being finished.
     */
    cashDue:
      isBilledRecipient(row.toPartner.type) &&
      (order
        ? order.paymentStatus !== "PAID" && order.status !== "CANCELLED" && !order.totalAmount?.isZero()
        : row.status === "sent"),
    /** True once nobody may act on it. One taken up in time can be finished. */
    isExpired: referralLapsed(row),
    // The chain, with its numbers already rendered. A client showing "أُعيدت
    // إلى RX-2026-00043" must not have to know how a reference is built.
    parent: parent ? withReference(parent) : null,
    children: seen.map(withReference),
  };
}

/** Past its thirty days, and not taken up before they ran out. */
export const referralLapsed = (r: { expiresAt: Date | null; status: string; toPartner: { type: string } }) =>
  paperLapsed({ expiresAt: r.expiresAt, pharmacy: r.toPartner.type === "PHARMACY", received: r.status !== "sent" });

/** The minimum `REFERRAL_INCLUDE` selects for a parent or a child. */
type ChainLink = { kind: ReferralKind; seq: number; createdAt: Date };
type ChainLinkWithParties = ChainLink & { fromPartnerId: string; toPartnerId: string };

/** Generic so the caller keeps every field it selected, plus the number. */
function withReference<L extends ChainLink>(link: L) {
  return { ...link, referenceNumber: referralNumber(link.kind, link.seq, link.createdAt) };
}

function safeVerifyUrl(
  doc: { id: string; kind: ReferralKind; seq: number; createdAt: Date },
  reference: string
): string | null {
  try {
    return documentVerifyUrl(reference, documentVerifyCode(doc));
  } catch (error) {
    console.error("[referral] cannot sign a document verification code", error);
    return null;
  }
}

/**
 * Limit a referral query to what this caller is party to.
 *
 * A referral is visible to its sender and its recipient — nobody else in the
 * complex, since it carries another provider's clinical note about a patient.
 * Platform roles see everything, as they do elsewhere.
 *
 * Fails closed: a caller who is nobody's partner matches nothing.
 */
export function referralScopeFor(identity: Identity): Prisma.ComplexReferralWhereInput {
  if (isPlatformRole(identity.role)) return {};
  const party = referralPartyOf(identity);
  if (!party) return { id: "__no_such_referral__" };
  return { OR: [{ fromPartnerId: party }, { toPartnerId: party }] };
}
