import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { PROVIDER_SLOTS_IN_PRECEDENCE } from "@/lib/order-slots";

type Ctx = { params: Promise<{ id: string }> };

// عرض الإحصائيات (req L139) — members, sections, the members' orders and the
// referrals written inside the complex.
export const GET = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  if (!(await prisma.medicalComplex.findFirst({ where: { id, deletedAt: null }, select: { id: true } }))) {
    return fail(ErrorCode.NOT_FOUND, 404, "المجمع غير موجود", { requestId });
  }
  const members = (await prisma.partner.findMany({ where: { complexId: id, deletedAt: null }, select: { id: true } })).map((m) => m.id);
  const byMembers = { deletedAt: null, OR: PROVIDER_SLOTS_IN_PRECEDENCE.map((slot) => ({ [slot]: { in: members } })) };

  const [departments, completedOrders, openOrders, referrals, completedReferrals] = await Promise.all([
    prisma.department.count({ where: { complexId: id } }),
    prisma.order.count({ where: { ...byMembers, status: "COMPLETED" } }),
    prisma.order.count({ where: { ...byMembers, status: { notIn: ["COMPLETED", "CANCELLED"] } } }),
    prisma.complexReferral.count({ where: { complexId: id } }),
    prisma.complexReferral.count({ where: { complexId: id, status: "completed" } }),
  ]);
  return ok({ partners: members.length, departments, completedOrders, openOrders, referrals, completedReferrals }, { requestId });
});
