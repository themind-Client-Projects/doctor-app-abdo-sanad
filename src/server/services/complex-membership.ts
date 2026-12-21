import type { Prisma } from "@prisma/client";
import { ErrorCode, fail } from "@/lib/api-response";

/**
 * Who belongs to which complex — the one place it is written.
 *
 * The members dialog, the partner form and onboarding each wrote it their own
 * way. Only the first refused a complex inside a complex and only the first
 * opened the COMPLEX channel, so a doctor linked from the partner form was a
 * member on paper: no channel, and no membership discount inside the complex.
 */

export class ComplexMembershipError extends Error {
  constructor(
    readonly status: 404 | 409 | 422,
    message: string
  ) {
    super(message);
    this.name = "ComplexMembershipError";
  }
}

const CODE = {
  404: ErrorCode.NOT_FOUND,
  409: ErrorCode.DUPLICATE_RESOURCE,
  422: ErrorCode.BUSINESS_RULE_VIOLATION,
} as const;

/** A refusal as its own response, or null when the error is something else. */
export function membershipFailure(error: unknown, requestId?: string) {
  return error instanceof ComplexMembershipError
    ? fail(CODE[error.status], error.status, error.message, { requestId })
    : null;
}

/**
 * Put a partner in a complex, move them to another, or take them out (`null`).
 *
 * Membership is stored in three places that must agree: `Partner.complexId`,
 * `DoctorProfile.complexId` for a doctor, and the COMPLEX channel row. Saving
 * the complex they are already in only brings the three back in step — it does
 * not re-judge the link, so old data does not block an unrelated edit.
 */
export async function setComplexMembership(
  tx: Prisma.TransactionClient,
  partnerId: string,
  complexId: string | null
): Promise<{ from: string | null; to: string | null }> {
  const partner = await tx.partner.findFirst({
    where: { id: partnerId, deletedAt: null },
    select: {
      type: true,
      userId: true,
      complexId: true,
      complex: { select: { name: true } },
      ownedComplex: { select: { id: true, name: true, deletedAt: true } },
    },
  });
  if (!partner) throw new ComplexMembershipError(404, "الشريك غير موجود");

  let to: string | null = null;
  if (complexId) {
    const complex = await tx.medicalComplex.findFirst({
      where: { id: complexId, deletedAt: null },
      select: { id: true, name: true, partnerId: true },
    });
    if (!complex) throw new ComplexMembershipError(404, "المجمع غير موجود");
    to = complex.name;

    if (partner.complexId !== complexId) {
      if (complex.partnerId === partnerId) {
        throw new ComplexMembershipError(422, "لا يمكن ضمّ المجمع إلى نفسه");
      }
      // "The pharmacy in my complex" stops having one answer once complexes
      // nest, and referral is built on that phrase.
      if (partner.ownedComplex && !partner.ownedComplex.deletedAt) {
        throw new ComplexMembershipError(
          422,
          `«${partner.ownedComplex.name}» مجمع قائم بذاته — لا يمكن ضمّه إلى مجمع آخر`
        );
      }
    }
  }

  await tx.partner.update({ where: { id: partnerId }, data: { complexId } });
  if (partner.type === "DOCTOR") {
    await tx.doctorProfile.updateMany({ where: { userId: partner.userId }, data: { complexId } });
  }
  if (complexId) {
    // `update: {}` — a channel an administrator suspended stays suspended.
    await tx.partnerChannel.upsert({
      where: { partnerId_channel: { partnerId, channel: "COMPLEX" } },
      update: {},
      create: { partnerId, channel: "COMPLEX" },
    });
  } else {
    // Leaving the complex means leaving its storefront. Past orders keep their
    // own `source`, so history is unaffected.
    await tx.partnerChannel.deleteMany({ where: { partnerId, channel: "COMPLEX" } });
  }

  return { from: partner.complex?.name ?? null, to };
}

/**
 * Open a complex owned by this partner.
 *
 * `MedicalComplex.partnerId` is unique and a deleted complex keeps its row, so
 * its referrals keep the complex they were written in. An owner who opens one
 * again gets that same row back — with the new name and sections, and none of
 * the old picture or referral rate.
 */
export async function openComplex(
  tx: Prisma.TransactionClient,
  input: { partnerId: string; name: string; departments?: string[] }
) {
  const owner = await tx.partner.findFirst({
    where: { id: input.partnerId, deletedAt: null },
    select: { complexId: true, ownedComplex: { select: { id: true, name: true, deletedAt: true } } },
  });
  if (!owner) throw new ComplexMembershipError(404, "الشريك غير موجود");
  if (owner.complexId) {
    throw new ComplexMembershipError(422, "هذا الشريك منتسب لمجمع آخر — أزله منه أولاً، فلا يكون مجمع داخل مجمع");
  }
  if (owner.ownedComplex && !owner.ownedComplex.deletedAt) {
    throw new ComplexMembershipError(409, `هذا الشريك يملك مجمع «${owner.ownedComplex.name}» بالفعل`);
  }

  const complex = owner.ownedComplex
    ? await tx.medicalComplex.update({
        where: { id: owner.ownedComplex.id },
        data: { name: input.name, deletedAt: null, imageUrl: null, referralRate: null },
      })
    : await tx.medicalComplex.create({ data: { partnerId: input.partnerId, name: input.name } });

  await tx.department.deleteMany({ where: { complexId: complex.id } });
  const names = [...new Set((input.departments ?? []).map((n) => n.trim()).filter(Boolean))];
  if (names.length > 0) {
    await tx.department.createMany({ data: names.map((name) => ({ complexId: complex.id, name })) });
  }
  return complex;
}

/**
 * Close a complex. Its members go back to standing alone; its row, sections and
 * every referral written inside it stay — deleting the row took the referrals,
 * which are medical records, with it.
 */
export async function closeComplex(tx: Prisma.TransactionClient, complexId: string) {
  const members = await tx.partner.findMany({ where: { complexId }, select: { id: true } });
  const ids = members.map((m) => m.id);
  await tx.partner.updateMany({ where: { complexId }, data: { complexId: null } });
  await tx.doctorProfile.updateMany({ where: { complexId }, data: { complexId: null } });
  await tx.partnerChannel.deleteMany({ where: { partnerId: { in: ids }, channel: "COMPLEX" } });
  await tx.medicalComplex.update({ where: { id: complexId }, data: { deletedAt: new Date() } });
  return ids.length;
}

/** A to-one relation cannot be filtered in Prisma, so a closed complex is dropped here. */
export function liveComplex<T extends { deletedAt: Date | null }>(complex: T | null | undefined): Omit<T, "deletedAt"> | null {
  if (!complex || complex.deletedAt) return null;
  const { deletedAt: _deletedAt, ...rest } = complex;
  void _deletedAt;
  return rest;
}
