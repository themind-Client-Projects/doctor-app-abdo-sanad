import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { logAction } from "@/server/services/audit";

type Ctx = { params: Promise<{ id: string }> };

const centreOf = (id: string) =>
  prisma.partner.findFirst({ where: { id, type: "RADIOLOGY" }, select: { id: true, name: true } });

const equipmentSchema = z
  .object({
    name: z.string().trim().min(2, { message: "اسم الجهاز مطلوب" }).max(120),
    type: z.string().trim().min(2, { message: "نوع الجهاز مطلوب" }).max(60),
  })
  .strict();

// «مراكز الأشعة: أنواع الأجهزة» (req L166) — the table existed and nothing read
// or wrote it.
export const GET = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  if (!(await centreOf(id))) return fail(ErrorCode.NOT_FOUND, 404, "ليس مركز أشعة", { requestId });
  const rows = await prisma.radiologyEquipment.findMany({
    where: { centerId: id },
    orderBy: [{ type: "asc" }, { name: "asc" }],
    select: { id: true, name: true, type: true, isActive: true },
  });
  return ok(rows, { requestId });
});

export const POST = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, equipmentSchema);
  const centre = await centreOf(id);
  if (!centre) return fail(ErrorCode.NOT_FOUND, 404, "ليس مركز أشعة", { requestId });

  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.radiologyEquipment.create({ data: { centerId: id, ...input } });
    await logAction(
      { userId: identity.userId, action: "إضافة جهاز أشعة", entityType: "partner", entityId: id, subject: centre.name, details: { name: input.name } },
      tx
    );
    return created;
  });
  return ok(row, { status: 201, requestId });
});

export { equipmentSchema };
