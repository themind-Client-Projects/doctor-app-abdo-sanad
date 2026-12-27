import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { logAction } from "@/server/services/audit";

type Ctx = { params: Promise<{ id: string; equipmentId: string }> };

const schema = z
  .object({
    name: z.string().trim().min(2, { message: "اسم الجهاز مطلوب" }).max(120).optional(),
    type: z.string().trim().min(2, { message: "نوع الجهاز مطلوب" }).max(60).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

// Both writes are scoped to the centre in the URL, so one centre's device can
// not be reached through another's page.
export const PATCH = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id, equipmentId } = await params;
  const input = await parseBody(req, schema);
  const { count } = await prisma.radiologyEquipment.updateMany({ where: { id: equipmentId, centerId: id }, data: input });
  if (count === 0) return fail(ErrorCode.NOT_FOUND, 404, "الجهاز غير موجود", { requestId });
  const row = await prisma.radiologyEquipment.findUniqueOrThrow({ where: { id: equipmentId } });
  await logAction({
    userId: identity.userId,
    action: input.isActive === undefined ? "تعديل جهاز أشعة" : input.isActive ? "تشغيل جهاز أشعة" : "إيقاف جهاز أشعة",
    entityType: "partner",
    entityId: id,
    subject: row.name,
  });
  return ok(row, { requestId });
});

export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id, equipmentId } = await params;
  const row = await prisma.radiologyEquipment.findFirst({ where: { id: equipmentId, centerId: id }, select: { name: true } });
  if (!row) return fail(ErrorCode.NOT_FOUND, 404, "الجهاز غير موجود", { requestId });
  await prisma.radiologyEquipment.deleteMany({ where: { id: equipmentId, centerId: id } });
  await logAction({ userId: identity.userId, action: "حذف جهاز أشعة", entityType: "partner", entityId: id, subject: row.name });
  return ok({ message: "حُذف الجهاز" }, { requestId });
});

export { schema };
