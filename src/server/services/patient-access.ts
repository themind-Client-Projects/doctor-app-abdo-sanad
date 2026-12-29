import type { Prisma } from "@prisma/client";
import type { Identity } from "@/lib/api-auth";
import { isPlatformRole } from "@/lib/roles";
import { prisma } from "@/lib/prisma";
import { orderScopeFor } from "@/lib/order-slots";
import { acceptedOrderIds } from "./field-work";
import { referralPartyOf } from "./referral";

/**
 * Does this caller have a care relationship with this patient?
 *
 * One question, asked by three different features, and it has to be answered
 * the same way each time:
 *
 *   - the referral form, deciding who may be named in a referral
 *   - "مرضاي", deciding whose patients to list
 *   - the medical file, deciding who may read and rewrite allergies
 *
 * The third is why this is a module rather than a helper inside the referral
 * service. The file endpoint had NO relationship check: any doctor in the
 * system could read any patient's allergies, chronic diseases and current
 * medications by id, and any doctor or nurse could REWRITE them. A wrong
 * allergy list is not a privacy problem, it is a clinical safety one.
 *
 * Four ways to hold a patient:
 *
 *   1. An **order** assigned to you — a walk-in at a lab or a pharmacy.
 *   2. An **appointment** — a doctor's consultation.
 *   3. A **referral you are party to** — the colleague down the corridor sent
 *      them to you. Without this the chain inside a complex breaks at its
 *      second hop. Kept after either of you leaves the complex.
 *   4. A **prescription** you wrote, or that names you as the pharmacy.
 *      `Prescription.orderId` is optional, so a pharmacy can dispense to
 *      someone it holds through no order at all — and without this it would see
 *      that patient on its prescriptions screen while "مرضاي" and the referral
 *      form both denied the person existed.
 *
 * Platform roles (SUPER_ADMIN, OPERATIONS) are not asked: they dispatch and
 * support across the whole platform, and every screen they use is already
 * theirs. The patient themselves is not asked either — callers check that
 * separately, because "is this me" is a different question from "am I treating
 * this person".
 */

export type PatientContact = { id: string; name: string; phone: string };

/**
 * Which prescriptions count as this caller's, or null when none ever can.
 *
 * Null rather than a fails-closed `where`, so the caller skips the query
 * entirely — a LAB, NURSE, RADIOLOGY or DRIVER holds no prescriptions by any
 * column, and asking the database to prove that on every request is waste.
 */
export function prescriptionScopeFor(
  identity: Identity
): Prisma.PrescriptionWhereInput | null {
  // `deletedAt: null` on every branch, matching the order and appointment
  // sources beside it. A soft-deleted prescription must not keep a care
  // relationship alive that the platform has already retracted.
  if (isPlatformRole(identity.role)) return { deletedAt: null };
  if (identity.role === "PHARMACY") {
    // No partnerId means the account is not linked to a pharmacy yet; matching
    // `pharmacyId: null` would hand it every unassigned prescription.
    return identity.partnerId
      ? { pharmacyId: identity.partnerId, deletedAt: null }
      : null;
  }
  if (identity.role === "DOCTOR" && identity.doctorProfileId) {
    return { doctorId: identity.doctorProfileId, deletedAt: null };
  }
  // A lab or radiology request from the doctor's five-kind form (#20) is held
  // through `recipientId`. That makes its patient one the section is treating,
  // exactly as an assigned order does. Only once sent — `recipientId` is never
  // written on a draft.
  if ((identity.role === "LAB" || identity.role === "RADIOLOGY") && identity.partnerId) {
    return { recipientId: identity.partnerId, kind: identity.role, deletedAt: null };
  }
  return null;
}

/**
 * The prescriptions that make a patient this caller's.
 *
 * A section holds one until the doctor withdraws it, which he can only do
 * before the section receives it: sent to the wrong lab and taken back, it left
 * that lab with the patient's file. What the doctor wrote stays his.
 */
export function carePrescriptionWhere(identity: Identity): Prisma.PrescriptionWhereInput | null {
  const scope = prescriptionScopeFor(identity);
  if (!scope || identity.role === "DOCTOR" || isPlatformRole(identity.role)) return scope;
  return { ...scope, status: { not: "cancelled" } };
}

/**
 * The referrals that make a patient this partner's, in either direction.
 * Having sent one means they already held the patient. Having been sent one
 * counts until it is withdrawn or refused — unless they had received it, for
 * then they did treat them.
 */
export function careReferralWhere(partnerId: string): Prisma.ComplexReferralWhereInput {
  return {
    OR: [
      { fromPartnerId: partnerId },
      {
        toPartnerId: partnerId,
        OR: [
          { status: { notIn: ["cancelled", "rejected"] } },
          { events: { some: { status: { in: ["received", "in_progress", "completed"] } } } },
        ],
      },
    ],
  };
}

/**
 * The caller's latest order for this patient. A nurse holds one only from
 * «موافق» on (#33) — being dispatched to is not yet treating.
 */
async function heldOrder(identity: Identity, patientId: string) {
  const orders = await prisma.order.findMany({
    where: { patientId, deletedAt: null, ...orderScopeFor(identity) },
    select: { id: true, patientName: true, patientPhone: true },
    orderBy: { createdAt: "desc" },
    ...(identity.role === "NURSE" ? {} : { take: 1 }),
  });
  if (identity.role !== "NURSE") return orders[0] ?? null;
  const accepted = await acceptedOrderIds(identity, orders.map((o) => o.id));
  return orders.find((o) => accepted.has(o.id)) ?? null;
}

/**
 * The strongest evidence this caller holds the patient, or null.
 *
 * Returns the contact details denormalised on whichever record carried them, so
 * a recipient still reads the right name and number after a profile edit.
 */
export async function resolvePatientForCaller(
  identity: Identity,
  patientId: string
): Promise<PatientContact | null> {
  const party = referralPartyOf(identity);
  const prescriptionWhere = carePrescriptionWhere(identity);

  const [order, appointment, referral, prescription] = await Promise.all([
    heldOrder(identity, patientId),
    identity.doctorProfileId
      ? prisma.appointment.findFirst({
          where: { patientId, doctorId: identity.doctorProfileId, deletedAt: null },
          select: { id: true },
        })
      : Promise.resolve(null),
    party
      ? prisma.complexReferral.findFirst({
          where: { patientId, ...careReferralWhere(party) },
          select: { patientName: true, patientPhone: true },
          orderBy: { createdAt: "desc" },
        })
      : Promise.resolve(null),
    prescriptionWhere
      ? prisma.prescription.findFirst({
          where: { patientId, ...prescriptionWhere },
          select: { id: true },
        })
      : Promise.resolve(null),
  ]);

  if (!order && !appointment && !referral && !prescription) return null;

  // Whichever record we have carries the details as given at booking — the most
  // reliable contact we hold. An appointment carries none, so fall back to the
  // account.
  const denormalised = order ?? referral;
  if (denormalised?.patientName && denormalised.patientPhone) {
    return { id: patientId, name: denormalised.patientName, phone: denormalised.patientPhone };
  }

  const user = await prisma.user.findUnique({
    where: { id: patientId },
    select: { name: true, phone: true },
  });
  if (!user) return null;

  return {
    id: patientId,
    name: denormalised?.patientName ?? user.name ?? "—",
    phone: denormalised?.patientPhone ?? user.phone ?? "—",
  };
}

/**
 * May this caller open this patient's medical file?
 *
 * The file is the most sensitive record in the app, so the rule is the care
 * relationship above — plus the two cases that are not relationships at all:
 * a platform role, and the patient reading their own file.
 */
export async function canAccessPatientRecord(
  identity: Identity,
  patientId: string
): Promise<boolean> {
  if (isPlatformRole(identity.role)) return true;
  if (identity.role === "PATIENT") return identity.userId === patientId;
  return (await resolvePatientForCaller(identity, patientId)) !== null;
}
