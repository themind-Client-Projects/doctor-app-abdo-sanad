import { z } from "zod";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { ROLES, isPlatformRole, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { changesOf, logAction } from "@/server/services/audit";

type Ctx = { params: Promise<{ id: string }> };

const updateSchema = z
  .object({
    name: z.string().trim().min(2).max(64).optional(),
    isActive: z.boolean().optional(),
    areas: z.array(z.string().trim().min(1).max(64)).max(200).optional(),
  })
  .strict();

export const GET = withAuth<Ctx>({ roles: ROLES.STAFF }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  // The platform's own volumes are for its staff, as in the list.
  const data = isPlatformRole(identity.role)
    ? await prisma.governorate.findUnique({
        where: { id },
        include: { _count: { select: { partners: true, orders: true, users: true } } },
      })
    : await prisma.governorate.findUnique({ where: { id } });

  if (!data) return fail(ErrorCode.NOT_FOUND, 404, "المحافظة غير موجودة", { requestId });
  return ok(data, { requestId });
});

export const PATCH = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, updateSchema);

  const before = await prisma.governorate.findUnique({ where: { id } });
  if (!before) return fail(ErrorCode.NOT_FOUND, 404, "المحافظة غير موجودة", { requestId });

  const data = await prisma.$transaction(async (tx) => {
    const updated = await tx.governorate.update({
      where: { id },
      data: {
        name: input.name,
        isActive: input.isActive,
        ...(input.areas ? { areas: input.areas } : {}),
      },
      include: { _count: { select: { partners: true, orders: true, users: true } } },
    });

    // «تحديد المحافظات» on a service and on a contract is a list of NAMES, and
    // the patient app matches it by name. Renaming only the governorate left
    // every provider extended to it serving a place that no longer existed.
    if (updated.name !== before.name) {
      await tx.$executeRaw`
        UPDATE "ServiceConfig" SET governorates = (
          SELECT jsonb_agg(CASE WHEN e = to_jsonb(${before.name}::text) THEN to_jsonb(${updated.name}::text) ELSE e END)
          FROM jsonb_array_elements(governorates) e)
        WHERE governorates @> jsonb_build_array(${before.name}::text)`;
      await tx.$executeRaw`
        UPDATE "Contract" SET governorates = (
          SELECT jsonb_agg(CASE WHEN e = to_jsonb(${before.name}::text) THEN to_jsonb(${updated.name}::text) ELSE e END)
          FROM jsonb_array_elements(governorates) e)
        WHERE governorates @> jsonb_build_array(${before.name}::text)`;
    }

    const changes = changesOf({ name: before.name, isActive: before.isActive, areas: before.areas as string[] }, input);
    if (Object.keys(changes).length > 0) {
      await logAction(
        { userId: identity.userId, action: "تعديل محافظة", entityType: "governorate", entityId: id, subject: updated.name, changes },
        tx
      );
    }
    return updated;
  }, TX_OPTIONS);

  return ok(data, { requestId });
});

export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const existing = await prisma.governorate.findUnique({
    where: { id },
    select: {
      name: true,
      _count: {
        select: {
          partners: true,
          orders: true,
          users: true,
          bloodBankRequests: true,
          addresses: true,
          employeeStatuses: true,
        },
      },
    },
  });
  if (!existing) return fail(ErrorCode.NOT_FOUND, 404, "المحافظة غير موجودة", { requestId });

  // Most of these point here with a nullable FK, so a delete would not fail —
  // it would quietly null out where an order, a donor or an address was. Trips
  // hold the id with no FK, services and contracts hold the name.
  // Deactivating removes it from the pickers and keeps the history.
  const [trips, services, contracts] = await Promise.all([
    prisma.order.count({ where: { destinationGovernorateId: id } }),
    prisma.serviceConfig.count({ where: { governorates: { array_contains: [existing.name] } } }),
    prisma.contract.count({ where: { governorates: { array_contains: [existing.name] } } }),
  ]);
  const linked = Object.values(existing._count).reduce((a, n) => a + n, 0) + trips + services + contracts;
  if (linked > 0) {
    return fail(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      422,
      `لا يمكن حذف محافظة مرتبطة بـ ${linked} سجل — عطّلها بدلاً من حذفها`,
      { requestId }
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.governorate.delete({ where: { id } });
    await logAction(
      { userId: identity.userId, action: "حذف محافظة", entityType: "governorate", entityId: id, subject: existing.name },
      tx
    );
  }, TX_OPTIONS);
  return ok({ message: "تم حذف المحافظة" }, { requestId });
});

export { updateSchema };
