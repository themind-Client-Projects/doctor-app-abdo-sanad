import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, keysetArgs, ok, okList, toPage } from "@/lib/api-response";
import { invoiceNumber, invoiceState } from "@/lib/ledger";
import { dateish, money, parseBody, parseQuery } from "@/lib/validation";
import { INVOICE_INCLUDE, InvoiceError, createInvoice } from "@/server/services/invoices";
import { searchPartnerIds } from "@/server/services/search-ids";

/**
 * Platform-wide invoices — "الفواتير والمدفوعات" (req L245).
 *
 * `status` filters on what is TRUE today: «متأخرة» is any unpaid invoice past
 * its date, whatever the column says. `meta.summary` totals the search, not the
 * page and not the status chosen — the tiles are the four statuses side by side.
 */

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const listQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  partnerId: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
  status: z.preprocess(emptyToUndefined, z.enum(["pending", "paid", "overdue", "cancelled"]).optional()),
  /** Partner, reason, or the number — «F-0012» or 12. */
  q: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(80).optional()),
});

const createSchema = z
  .object({
    partnerId: z.string().trim().min(1, { message: "الشريك مطلوب" }),
    orderId: z.string().trim().min(1).nullable().optional(),
    amount: money(z.number().positive({ message: "المبلغ يجب أن يكون أكبر من صفر" })),
    reason: z.string().trim().min(3, { message: "اذكر سبب الفاتورة" }).max(300),
    dueDate: dateish,
    status: z.enum(["pending", "paid"]).default("pending"),
  })
  .strict();

const OPEN = { notIn: ["paid", "cancelled"] };

export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { cursor, limit, partnerId, status, q } = parseQuery(req.nextUrl.searchParams, listQuerySchema);
  const now = new Date();

  const scope: Prisma.InvoiceWhereInput[] = [];
  if (partnerId) scope.push({ partnerId });
  if (q) {
    const seq = Number(/^(?:f-?)?0*(\d{1,9})$/i.exec(q)?.[1]);
    scope.push({
      OR: [
        { partnerId: { in: (await searchPartnerIds(q)) ?? [] } },
        { reason: { contains: q, mode: "insensitive" } },
        ...(Number.isInteger(seq) ? [{ seq }] : []),
      ],
    });
  }

  const byStatus: Prisma.InvoiceWhereInput[] =
    status === "pending"
      ? [{ status: OPEN, dueDate: { gte: now } }]
      : status === "overdue"
        ? [{ status: OPEN, dueDate: { lt: now } }]
        : status
          ? [{ status }]
          : [];

  const keyset = keysetArgs(cursor, limit);
  const total = (where: Prisma.InvoiceWhereInput) =>
    prisma.invoice.aggregate({ where: { AND: [...scope, where] }, _sum: { amount: true }, _count: true });

  const [rows, open, overdue, paid] = await Promise.all([
    prisma.invoice.findMany({
      where: { AND: [...scope, ...byStatus, ...(keyset.where ? [keyset.where] : [])] },
      include: INVOICE_INCLUDE,
      orderBy: keyset.orderBy,
      take: keyset.take,
    }),
    total({ status: OPEN }),
    total({ status: OPEN, dueDate: { lt: now } }),
    total({ status: "paid" }),
  ]);

  const { items, page } = toPage(rows, limit);
  const figure = (t: typeof open) => ({ amount: t._sum.amount ?? new Prisma.Decimal(0), count: t._count });
  return okList(
    items.map((i) => ({ ...i, number: invoiceNumber(i.seq), state: invoiceState(i, now) })),
    page,
    { requestId, summary: { open: figure(open), overdue: figure(overdue), paid: figure(paid) } }
  );
});

export const POST = withAuth({ roles: ROLES.ADMIN }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createSchema);

  try {
    const invoice = await createInvoice({
      partnerId: input.partnerId,
      orderId: input.orderId,
      amount: input.amount,
      reason: input.reason,
      dueDate: input.dueDate,
      paid: input.status === "paid",
      adminId: identity.userId,
    });
    return ok(
      { ...invoice, number: invoiceNumber(invoice.seq), state: invoiceState(invoice) },
      { status: 201, requestId }
    );
  } catch (error) {
    if (error instanceof InvoiceError) return fail(ErrorCode.NOT_FOUND, 404, error.message, { requestId });
    throw error;
  }
});

export { listQuerySchema };
export { createSchema };
