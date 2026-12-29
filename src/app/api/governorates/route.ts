import type { Governorate } from "@prisma/client";
import { z } from "zod";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { ROLES, isPlatformRole, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody, parseQuery } from "@/lib/validation";
import { logAction } from "@/server/services/audit";

/**
 * Governorates and their areas — the coverage map every other screen depends
 * on (`Order.governorateId`, `Partner.governorateId`, service coverage).
 *
 * This is real, editable system configuration, which is what "إعدادات النظام"
 * (req L265) administers.
 *
 * Not keyset-paginated on purpose: Iraq has 18 governorates. A cursor here
 * would be ceremony, and every consumer wants the whole list to fill a
 * `<select>`.
 */

const listQuerySchema = z.object({
  activeOnly: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

const areasSchema = z.array(z.string().trim().min(1).max(64)).max(200);

const createSchema = z
  .object({
    name: z.string().trim().min(2, { message: "اسم المحافظة مطلوب" }).max(64),
    isActive: z.boolean().default(true),
    areas: areasSchema.default([]),
  })
  .strict();

// Readable by any signed-in staff member — a driver's app needs the list to
// render an address form.
export const GET = withAuth({ roles: ROLES.STAFF }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { activeOnly } = parseQuery(req.nextUrl.searchParams, listQuerySchema);

  const list = { where: activeOnly ? { isActive: true } : {}, orderBy: { name: "asc" } } as const;
  // Counts, not rows: a governorate with 4,000 orders must not drag them into a
  // dropdown payload. The platform's own volumes are for its staff; a provider's
  // app needs the names.
  const data: (Governorate & { _count?: { partners: number; orders: number; users: number } })[] = isPlatformRole(identity.role)
    ? await prisma.governorate.findMany({ ...list, include: { _count: { select: { partners: true, orders: true, users: true } } } })
    : await prisma.governorate.findMany(list);

  return ok(data, { requestId });
});

export const POST = withAuth({ roles: ROLES.ADMIN }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createSchema);

  // `name` is @unique — a duplicate raises P2002, which withAuth maps to 409.
  const data = await prisma.$transaction(async (tx) => {
    const row = await tx.governorate.create({
      data: { name: input.name, isActive: input.isActive, areas: input.areas },
    });
    await logAction(
      { userId: identity.userId, action: "إضافة محافظة", entityType: "governorate", entityId: row.id, subject: row.name },
      tx
    );
    return row;
  }, TX_OPTIONS);

  return ok(data, { status: 201, requestId });
});

export { listQuerySchema };
export { createSchema };
