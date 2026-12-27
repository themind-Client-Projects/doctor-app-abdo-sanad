import { z } from "zod";
import { prisma, TX_OPTIONS } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { nonEmpty, parseBody } from "@/lib/validation";
import { logAction } from "@/server/services/audit";
import { membershipFailure, setComplexMembership } from "@/server/services/complex-membership";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Who belongs to a medical complex.
 *
 * Membership could only be set from the OTHER end — editing a partner and
 * picking a complex — so populating a complex meant opening every provider in
 * turn. Nobody did: 3 of 35 partners were linked to any complex, and 4 of 5
 * complexes had no members at all.
 *
 * That is not cosmetic. A complex with no members cannot do the thing a complex
 * exists for: a doctor referring a patient to ITS lab or ITS pharmacy. The
 * rules live in `setComplexMembership`, shared with the partner form.
 */

const addMemberSchema = z.object({ partnerId: nonEmpty }).strict();

// GET /api/complexes/[id]/members
export const GET = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const members = await prisma.partner.findMany({
    where: { complexId: id, deletedAt: null },
    select: { id: true, name: true, type: true, status: true, phone: true },
    orderBy: [{ type: "asc" }, { name: "asc" }],
  });

  return ok(members, { requestId });
});

// POST /api/complexes/[id]/members — attach a partner to this complex.
export const POST = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const { partnerId } = await parseBody(req, addMemberSchema);

  const partner = await prisma.partner.findFirst({
    where: { id: partnerId, deletedAt: null },
    select: { name: true, complexId: true },
  });
  if (partner?.complexId === id) {
    return fail(ErrorCode.DUPLICATE_RESOURCE, 409, "الشريك منتسب لهذا المجمع بالفعل", { requestId });
  }

  try {
    await prisma.$transaction(async (tx) => {
      const { to } = await setComplexMembership(tx, partnerId, id);
      await logAction(
        { userId: identity.userId, action: "ضمّ شريك إلى مجمع", entityType: "complex", entityId: id, subject: to, details: { partner: partner?.name } },
        tx
      );
    }, TX_OPTIONS);
  } catch (error) {
    const refused = membershipFailure(error, requestId);
    if (refused) return refused;
    throw error;
  }

  return ok({ message: "تمت إضافة الشريك إلى المجمع" }, { status: 201, requestId });
});

// DELETE /api/complexes/[id]/members?partnerId= — detach a partner.
export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const partnerId = req.nextUrl.searchParams.get("partnerId");
  if (!partnerId) {
    return fail(ErrorCode.VALIDATION_FAILED, 400, "معرف الشريك مطلوب", { requestId });
  }

  const partner = await prisma.partner.findFirst({
    where: { id: partnerId, complexId: id, deletedAt: null },
    select: { name: true },
  });
  if (!partner) {
    return fail(ErrorCode.NOT_FOUND, 404, "الشريك غير منتسب لهذا المجمع", { requestId });
  }

  await prisma.$transaction(async (tx) => {
    const { from } = await setComplexMembership(tx, partnerId, null);
    await logAction(
      { userId: identity.userId, action: "إزالة شريك من مجمع", entityType: "complex", entityId: id, subject: from, details: { partner: partner.name } },
      tx
    );
  }, TX_OPTIONS);

  return ok({ message: "تمت إزالة الشريك من المجمع" }, { requestId });
});

export { addMemberSchema };
