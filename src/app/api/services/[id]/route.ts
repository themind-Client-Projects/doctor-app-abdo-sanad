import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { SERVICE_STATUS_LABELS, SERVICE_TYPE_LABELS } from "@/lib/labels";
import { sortedJson } from "@/lib/sorted-json";
import { changesOf, logAction } from "@/server/services/audit";
import { serviceStatus, workHoursSchema } from "../schema";

type Ctx = { params: Promise<{ id: string }> };

/**
 * `partnerId` and `serviceType` are deliberately absent: moving a config to a
 * different partner or service is a create-and-delete, not an edit. Allowing it
 * here would let one partner's configuration silently become another's.
 */
const updateSchema = z
  .object({
    status: serviceStatus.optional(),
    dailyCapacity: z.number().int().min(0).max(10_000).nullable().optional(),
    isHomeService: z.boolean().optional(),
    isBloodDraw: z.boolean().optional(),
    governorates: z.array(z.string()).optional(),
    /** `null` clears them — leaving the key out leaves them as they are. */
    workHours: workHoursSchema.nullable().optional(),
  })
  .strict();

const PARTNER = { select: { id: true, name: true, type: true, status: true } } as const;

export const GET = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const data = await prisma.serviceConfig.findUnique({ where: { id }, include: { partner: PARTNER } });
  if (!data) return fail(ErrorCode.NOT_FOUND, 404, "الخدمة غير موجودة", { requestId });
  return ok(data, { requestId });
});

// PATCH /api/services/[id] — activate / suspend / pause / set capacity.
export const PATCH = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, updateSchema);

  const before = await prisma.serviceConfig.findUnique({ where: { id }, include: { partner: PARTNER } });
  if (!before) return fail(ErrorCode.NOT_FOUND, 404, "الخدمة غير موجودة", { requestId });

  const fields = {
    status: input.status,
    dailyCapacity: input.dailyCapacity,
    isHomeService: input.isHomeService,
    isBloodDraw: input.isBloodDraw,
    governorates: input.governorates,
    workHours: input.workHours === null ? {} : input.workHours,
  };
  const label = SERVICE_TYPE_LABELS[before.serviceType];

  const data = await prisma.$transaction(async (tx) => {
    const saved = await tx.serviceConfig.update({ where: { id }, data: fields, include: { partner: PARTNER } });
    const changes = changesOf<Record<string, unknown>>(
      { ...before, workHours: sortedJson(before.workHours) },
      { ...fields, workHours: sortedJson(fields.workHours) }
    );
    if (Object.keys(changes).length > 0) {
      await logAction(
        {
          userId: identity.userId,
          action:
            input.status && input.status !== before.status
              ? `خدمة «${label}»: ${SERVICE_STATUS_LABELS[input.status]}`
              : `تعديل خدمة «${label}»`,
          entityType: "service",
          entityId: id,
          subject: before.partner.name,
          changes,
        },
        tx
      );
    }
    return saved;
  });

  return ok(data, { requestId });
});

export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  await prisma.$transaction(async (tx) => {
    const row = await tx.serviceConfig.delete({ where: { id }, include: { partner: PARTNER } });
    await logAction(
      {
        userId: identity.userId,
        action: `حذف خدمة «${SERVICE_TYPE_LABELS[row.serviceType]}»`,
        entityType: "service",
        entityId: id,
        subject: row.partner.name,
      },
      tx
    );
  });
  return ok({ message: "تم حذف الخدمة" }, { requestId });
});

export { updateSchema };
