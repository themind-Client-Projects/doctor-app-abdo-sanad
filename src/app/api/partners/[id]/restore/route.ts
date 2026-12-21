import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { logAction } from "@/server/services/audit";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/partners/[id]/restore — bring an archived partner back, suspended.
// Whether they work again is the owner's next press, «تفعيل», which also turns
// their login on.
export const POST = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const partner = await prisma.partner.findFirst({
    where: { id, deletedAt: { not: null } },
    select: { name: true, user: { select: { deletedAt: true } } },
  });
  if (!partner) return fail(ErrorCode.NOT_FOUND, 404, "الشريك غير موجود في الأرشيف", { requestId });
  if (partner.user.deletedAt) {
    return fail(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      422,
      "حُذف حساب هذا الشريك من «المستخدمون» — أضفه شريكاً جديداً",
      { requestId }
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.partner.update({ where: { id }, data: { deletedAt: null, status: "SUSPENDED" } });
    await logAction(
      { userId: identity.userId, action: "استعادة شريك مؤرشف", entityType: "partner", entityId: id, subject: partner.name },
      tx
    );
  });
  return ok({ message: "استُعيد الشريك" }, { requestId });
});
