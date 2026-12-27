import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { okList } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import {
  CALL_DAYS,
  CALL_SELECT,
  CALL_STAGE_KEYS,
  ONLINE_CALL,
  dayWhere,
  presentCalls,
  stageWhere,
} from "@/server/services/online-calls";
import { searchOnlineCallIds } from "@/server/services/worklist-search";

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const listQuerySchema = z.object({
  /** An offset, not a keyset: the room is read in the order of its hours. */
  cursor: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  day: z.preprocess(emptyToUndefined, z.enum(CALL_DAYS).optional()),
  stage: z.preprocess(emptyToUndefined, z.enum(CALL_STAGE_KEYS).optional()),
  q: z.preprocess(emptyToUndefined, z.string().trim().max(120).optional()),
});

// GET /api/sanad-sessions — إدارة سند (req L445-453): the online consultations
// patients booked. See `online-calls.ts`.
export const GET = withAuth({ roles: ROLES.OPERATIONS }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { cursor, limit, day, stage, q } = parseQuery(req.nextUrl.searchParams, listQuerySchema);

  const base: Prisma.AppointmentWhereInput = { ...ONLINE_CALL, ...(day ? dayWhere(day) : {}) };
  const ids = await searchOnlineCallIds(q);
  if (ids) base.id = { in: ids };

  const [rows, ...counts] = await Promise.all([
    prisma.appointment.findMany({
      where: { AND: [base, stage ? stageWhere(stage) : {}] },
      // The next call first; the past, most recent first.
      orderBy: [{ date: day === "past" || !day ? "desc" : "asc" }, { id: "asc" }],
      skip: cursor,
      take: limit + 1,
      select: CALL_SELECT,
    }),
    ...CALL_STAGE_KEYS.map((s) => prisma.appointment.count({ where: { AND: [base, stageWhere(s)] } })),
  ]);
  const hasMore = rows.length > limit;
  return okList(
    await presentCalls(rows.slice(0, limit)),
    { nextCursor: hasMore ? String(cursor + limit) : null, hasMore, limit },
    { requestId, summary: { counts: Object.fromEntries(CALL_STAGE_KEYS.map((s, i) => [s, counts[i]])) } }
  );
});

export { listQuerySchema };
