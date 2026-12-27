import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, keysetArgs, ok, okList, toPage } from "@/lib/api-response";
import { nonEmpty, parseBody, parseQuery } from "@/lib/validation";
import { CONTACT_LABELS, orderContacts, type ContactType } from "@/server/services/order-contacts";
import { searchOrderIds } from "@/server/services/order-board";

const receiverType = z.enum(Object.keys(CONTACT_LABELS) as [ContactType, ...ContactType[]], {
  message: "الجهة غير صالحة",
});

// `callerId` is deliberately absent — it is the verified caller, never a
// client-supplied id. `.strict()` makes an unknown key a 400.
const createCallLogSchema = z
  .object({
    orderId: z.string({ message: "اختر الطلب" }).trim().min(1, { message: "اختر الطلب" }),
    receiverId: z.string({ message: "المستقبل مطلوب" }).trim().min(1, { message: "المستقبل مطلوب" }),
    receiverType,
    duration: z.number().int().nonnegative().max(24 * 3600).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict();

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const listQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  orderId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  receiverType: z.preprocess(emptyToUndefined, receiverType.optional()),
  /** The order, its patient, who was called, or the note. */
  q: z.preprocess(emptyToUndefined, z.string().trim().max(80).optional()),
});

// GET /api/call-logs — سجل المكالمات (req L421-431)
//
// `meta.summary` counts everything the filters match: the tiles above the table
// used to add up the hundred rows that happened to be loaded.
export const GET = withAuth({ roles: ROLES.OPERATIONS }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { cursor, limit, orderId, receiverType: type, q } = parseQuery(req.nextUrl.searchParams, listQuerySchema);

  const orders = await searchOrderIds(q);
  const where: Prisma.CallLogWhereInput = {
    ...(orderId ? { orderId } : {}),
    ...(type ? { receiverType: type } : {}),
    ...(q
      ? {
          OR: [
            { orderId: { in: orders ?? [] } },
            { receiver: { name: { contains: q, mode: "insensitive" } } },
            { caller: { name: { contains: q, mode: "insensitive" } } },
            { notes: { contains: q, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  const keyset = keysetArgs(cursor, limit);
  const [rows, all, withNotes] = await Promise.all([
    prisma.callLog.findMany({
      where: { AND: [where, keyset.where ?? {}] },
      orderBy: keyset.orderBy,
      take: keyset.take,
      include: {
        caller: { select: { name: true } },
        receiver: { select: { name: true } },
        order: { select: { orderNumber: true, patientName: true } },
      },
    }),
    prisma.callLog.aggregate({ where, _count: { _all: true }, _sum: { duration: true } }),
    prisma.callLog.count({ where: { AND: [where, { notes: { not: null } }, { notes: { not: "" } }] } }),
  ]);

  const { items, page } = toPage(rows, limit);
  return okList(items, page, {
    requestId,
    summary: { count: all._count._all, seconds: all._sum.duration ?? 0, withNotes },
  });
});

// POST /api/call-logs — Log a call, to someone who is really on the order.
export const POST = withAuth({ roles: ROLES.OPERATIONS }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createCallLogSchema);

  const contacts = await orderContacts(input.orderId);
  if (!contacts) return fail(ErrorCode.NOT_FOUND, 404, "الطلب غير موجود", { requestId });
  if (!contacts.some((c) => c.userId === input.receiverId && c.type === input.receiverType)) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "هذه الجهة ليست على الطلب — حدّث الصفحة", { requestId });
  }

  const data = await prisma.callLog.create({
    data: {
      orderId: input.orderId,
      callerId: identity.userId,
      receiverId: input.receiverId,
      receiverType: input.receiverType,
      duration: input.duration ?? null,
      notes: input.notes || null,
    },
  });

  return ok(data, { status: 201, requestId });
});

export { listQuerySchema };
export { createCallLogSchema };
