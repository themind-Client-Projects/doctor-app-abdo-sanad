import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, isPlatformRole, withAuth } from "@/lib/api-auth";
import { keysetArgs, okList, toPage } from "@/lib/api-response";
import { TRANSACTION_KINDS, movementText } from "@/lib/ledger";
import { parseQuery } from "@/lib/validation";
import { searchPartnerIds } from "@/server/services/search-ids";

/**
 * Platform-wide ledger — "سجل التحويلات" (req L243).
 *
 * Read-only on purpose: a movement is written by settlement, by the owner's
 * transfer, or by a debt taken from a balance, each together with the balance
 * it moves. A row authored here would break the invariant that every wallet
 * balance is the sum of its transactions.
 *
 * `meta.summary` totals everything the filters match, not the page.
 */

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const listQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  partnerId: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
  type: z.preprocess(emptyToUndefined, z.enum(["CREDIT", "DEBIT"]).optional()),
  kind: z.preprocess(emptyToUndefined, z.enum(TRANSACTION_KINDS).optional()),
  /** Partner, order number, or the wording. */
  q: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(80).optional()),
  /** Inclusive bounds on `createdAt`, as instants. */
  from: z.preprocess(emptyToUndefined, z.coerce.date().optional()),
  to: z.preprocess(emptyToUndefined, z.coerce.date().optional()),
});

/** Every provider's wallet movements are the owner's; a provider reads their
 *  own. The call centre is neither, and read them all. */
const LEDGER_READERS = ROLES.STAFF.filter((r) => r !== "OPERATIONS");

export const GET = withAuth({ roles: LEDGER_READERS }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { cursor, limit, partnerId, type, kind, q, from, to } = parseQuery(
    req.nextUrl.searchParams,
    listQuerySchema
  );

  const keyset = keysetArgs(cursor, limit);

  // The keyset predicate is itself a `createdAt` bound, so it has to be ANDed
  // with the date filter rather than merged — two `createdAt` keys in one
  // object would silently drop the first.
  const filters: Prisma.TransactionWhereInput[] = [];

  // A provider reads their own wallet's rows, whatever `?partnerId=` says; a
  // missing partner row matches nothing. Ledger rows are only safe to open to
  // staff because this is enforced here.
  if (!isPlatformRole(identity.role)) {
    filters.push({ wallet: { partnerId: identity.partnerId ?? "" } });
  } else if (partnerId) {
    filters.push({ wallet: { partnerId } });
  }
  if (type) filters.push({ type });
  if (kind) filters.push({ kind });
  if (from || to) {
    filters.push({ createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } });
  }
  if (q) {
    const partners = (await searchPartnerIds(q)) ?? [];
    filters.push({
      OR: [
        { wallet: { partnerId: { in: partners } } },
        { order: { orderNumber: { contains: q, mode: "insensitive" } } },
        { description: { contains: q, mode: "insensitive" } },
      ],
    });
  }

  const [rows, sums] = await Promise.all([
    prisma.transaction.findMany({
      where: { AND: keyset.where ? [...filters, keyset.where] : filters },
      include: {
        wallet: {
          select: {
            id: true,
            partnerId: true,
            partner: { select: { id: true, name: true, type: true } },
          },
        },
        order: { select: { id: true, orderNumber: true, serviceType: true } },
      },
      orderBy: keyset.orderBy,
      take: keyset.take,
    }),
    prisma.transaction.groupBy({
      by: ["type"],
      where: { AND: filters },
      _sum: { amount: true },
      _count: true,
    }),
  ]);

  const sumOf = (t: string) => sums.find((s) => s.type === t)?._sum.amount ?? new Prisma.Decimal(0);
  const { items, page } = toPage(rows, limit);
  return okList(
    items.map((t) => ({ ...t, description: movementText(t.description) })),
    page,
    {
      requestId,
      summary: {
        credit: sumOf("CREDIT"),
        debit: sumOf("DEBIT"),
        net: sumOf("CREDIT").minus(sumOf("DEBIT")),
        count: sums.reduce((n, s) => n + s._count, 0),
      },
    }
  );
});

export { listQuerySchema };
