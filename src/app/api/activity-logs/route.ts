import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { keysetArgs, okList, toPage } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import { ACTIVITY_SELECT, entityOptions, entitySpellings, presentActivity } from "@/server/services/activity-view";

/**
 * Audit trail — "سجل النشاطات" (req L70).
 *
 * Read-only by design, and admin-only: an audit log an admin can edit or
 * delete is not an audit log. There is deliberately no POST either — entries
 * are written by the services that perform the action, never by a client that
 * could claim any actor it likes.
 *
 * Every filter runs here, over the whole history. The screen filtered the
 * newest hundred rows in the browser, so anything older did not exist for it.
 */

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);
const role = z.enum([
  "SUPER_ADMIN", "OPERATIONS", "DOCTOR", "LAB", "PHARMACY", "NURSE", "DRIVER", "RADIOLOGY", "PATIENT",
]);

const listQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  userId: z.string().trim().min(1).optional(),
  role: z.preprocess(emptyToUndefined, role.optional()),
  entityType: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(64).optional()),
  entityId: z.string().trim().min(1).optional(),
  /** The action, or the name of who did it or of what it was done to. */
  q: z.preprocess(emptyToUndefined, z.string().trim().max(80).optional()),
  from: z.preprocess(emptyToUndefined, z.coerce.date().optional()),
  to: z.preprocess(emptyToUndefined, z.coerce.date().optional()),
});

export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const f = parseQuery(req.nextUrl.searchParams, listQuerySchema);

  const keyset = keysetArgs(f.cursor, f.limit);
  const filters: Prisma.ActivityLogWhereInput[] = [];
  if (f.userId) filters.push({ userId: f.userId });
  if (f.role) filters.push({ user: { role: f.role } });
  if (f.entityType) filters.push({ entityType: { in: entitySpellings(f.entityType) } });
  if (f.entityId) filters.push({ entityId: f.entityId });
  if (f.q) {
    filters.push({
      OR: [
        { action: { contains: f.q, mode: "insensitive" } },
        { user: { name: { contains: f.q, mode: "insensitive" } } },
        { details: { path: ["subject"], string_contains: f.q } },
      ],
    });
  }
  if (f.from || f.to) {
    filters.push({ createdAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) } });
  }
  if (keyset.where) filters.push(keyset.where);

  const [rows, kinds] = await Promise.all([
    prisma.activityLog.findMany({
      where: filters.length ? { AND: filters } : {},
      select: ACTIVITY_SELECT,
      orderBy: keyset.orderBy,
      take: keyset.take,
    }),
    // The filter offers the kinds the log holds, so no choice is always empty.
    f.cursor ? [] : prisma.activityLog.groupBy({ by: ["entityType"] }),
  ]);

  const { items, page } = toPage(rows, f.limit);
  return okList(await presentActivity(items), page, {
    requestId,
    ...(f.cursor ? {} : { summary: { entities: entityOptions(kinds.map((k) => k.entityType)) } }),
  });
});

export { listQuerySchema };
