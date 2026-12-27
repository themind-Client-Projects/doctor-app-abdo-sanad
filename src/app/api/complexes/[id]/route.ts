import { z } from "zod";
import { prisma, TX_OPTIONS } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody, safeUrl } from "@/lib/validation";
import { changesOf, logAction } from "@/server/services/audit";
import { closeComplex } from "@/server/services/complex-membership";

type Ctx = { params: Promise<{ id: string }> };

// `partnerId` (the complex owner) is deliberately absent — only the name and
// the card picture are editable, and `.strict()` makes any other key a 400.
const updateComplexSchema = z
  .object({
    name: z.string().trim().min(2, { message: "الاسم مطلوب" }).max(120).optional(),
    /**
     * The picture on the patient app's complex card (#48). A path under
     * /public or an https:// link — `safeUrl`, because it is rendered as an
     * <img> to every visitor. `null` removes it.
     */
    imageUrl: safeUrl.nullable().optional(),
    /**
     * #28 — the referral rate inside this complex, a percentage of a referred
     * order paid to the doctor who referred. `null` leaves it to each
     * provider's contract. The admin's alone.
     */
    referralRate: z.number().min(0).max(100).nullable().optional(),
  })
  .strict();

export const GET = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const data = await prisma.medicalComplex.findFirst({
    where: { id, deletedAt: null },
    include: {
      departments: { orderBy: { name: "asc" } },
      partners: { where: { deletedAt: null }, select: { id: true, name: true, type: true, status: true } },
      partner: { select: { id: true, name: true, status: true } },
    },
  });
  if (!data) return fail(ErrorCode.NOT_FOUND, 404, "غير موجود", { requestId });
  return ok(data, { requestId });
});

// PATCH — the body used to be spread into update, so `partnerId` (the complex
// owner) was rewritable by anyone. Only the name and the picture are editable.
//
// The picture is kept current «من لوحة المالك أو الموظف» (the user's request),
// so operations may set it; renaming a complex stays the admin's.
export const PATCH = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const { name, imageUrl, referralRate } = await parseBody(req, updateComplexSchema);
  if (referralRate !== undefined && identity.role !== "SUPER_ADMIN") {
    return fail(ErrorCode.FORBIDDEN, 403, "نسبة الإحالة من صلاحية الإدارة", { requestId });
  }
  if (name !== undefined && identity.role !== "SUPER_ADMIN") {
    return fail(ErrorCode.FORBIDDEN, 403, "تغيير اسم المجمع من صلاحية الإدارة", { requestId });
  }

  const before = await prisma.medicalComplex.findFirst({ where: { id, deletedAt: null } });
  if (!before) return fail(ErrorCode.NOT_FOUND, 404, "المجمع غير موجود", { requestId });

  const data = await prisma.$transaction(async (tx) => {
    const row = await tx.medicalComplex.update({ where: { id }, data: { name, imageUrl, referralRate } });
    const changes = changesOf<Record<string, unknown>>(
      { name: before.name, imageUrl: before.imageUrl, referralRate: before.referralRate === null ? null : Number(before.referralRate) },
      { name, imageUrl, referralRate }
    );
    if (Object.keys(changes).length > 0) {
      await logAction(
        { userId: identity.userId, action: "تعديل مجمع", entityType: "complex", entityId: id, subject: row.name, changes },
        tx
      );
    }
    return row;
  });
  return ok(data, { requestId });
});

// DELETE — close the complex; nothing written inside it is lost.
//
// It was a hard delete, and every referral of the complex cascaded with it.
export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const complex = await prisma.medicalComplex.findFirst({ where: { id, deletedAt: null }, select: { name: true } });
  if (!complex) return fail(ErrorCode.NOT_FOUND, 404, "المجمع غير موجود", { requestId });

  const members = await prisma.$transaction(async (tx) => {
    const count = await closeComplex(tx, id);
    await logAction(
      { userId: identity.userId, action: "حذف مجمع", entityType: "complex", entityId: id, subject: complex.name, details: { members: count } },
      tx
    );
    return count;
  }, TX_OPTIONS);
  return ok({ message: "تم الحذف", members }, { requestId });
});

export { updateComplexSchema };
