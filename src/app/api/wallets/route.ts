import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { keysetArgs, okList, toPage } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import { searchPartnerIds } from "@/server/services/search-ids";
import { unsettledOrderWhere } from "@/server/services/commission";

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const listQuerySchema = z.object({
  q: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(80).optional()),
  /** COMPLEX is not a partner type: it is the partners who own a complex. */
  type: z.preprocess(
    emptyToUndefined,
    z.enum(["DOCTOR", "LAB", "PHARMACY", "NURSE", "DRIVER", "RADIOLOGY", "COMPLEX"]).optional()
  ),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

// GET /api/wallets — every partner's account (admin view, req L239-246)
//
// Keyset order `(createdAt, id) desc`: a balance-ordered cursor is not stable,
// because a balance changes between pages and the client would see rows twice or
// not at all.
//
// Listed from the PARTNERS, not from the wallets. A partner with no wallet yet
// can still owe money, and their debt was in the total above and on no row.
//
// `meta.summary` totals the whole platform, whatever the filter.
export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { q, type, cursor, limit } = parseQuery(req.nextUrl.searchParams, listQuerySchema);
  const keyset = keysetArgs(cursor, limit);
  const ids = await searchPartnerIds(q);

  const filters: Prisma.PartnerWhereInput[] = [
    // A retired partner stays while there is money on their account.
    { OR: [{ deletedAt: null }, { wallet: { balance: { not: 0 } } }, { debts: { some: { status: { notIn: ["paid", "cancelled"] } } } }] },
  ];
  if (ids) filters.push({ id: { in: ids } });
  if (type === "COMPLEX") filters.push({ ownedComplex: { deletedAt: null } });
  else if (type) filters.push({ type });
  if (keyset.where) filters.push(keyset.where);

  const OPEN = { notIn: ["paid", "cancelled"] };

  const [partners, totals, overdrafts, debtTotals, dues] = await Promise.all([
    prisma.partner.findMany({
      where: { AND: filters },
      select: {
        id: true,
        name: true,
        type: true,
        createdAt: true,
        wallet: { select: { balance: true, totalEarnings: true } },
        ownedComplex: { select: { name: true } },
      },
      orderBy: keyset.orderBy,
      take: keyset.take,
    }),
    prisma.wallet.aggregate({ _sum: { balance: true, totalEarnings: true }, _count: true }),
    // A wallet below zero is money the PLATFORM is owed, and `_sum(balance)`
    // nets it off against everyone else's credit — so «إجمالي الأرصدة» quietly
    // understated what Warid owes by exactly the amount it is owed back.
    //
    // Reversal is where this comes from: it claws back the partner's full
    // share, and if the partner had already withdrawn it the balance goes
    // negative. That is correct — flooring the decrement would forgive a real
    // debt — but it has to be visible rather than netted.
    prisma.wallet.aggregate({ where: { balance: { lt: 0 } }, _sum: { balance: true }, _count: true }),
    prisma.debt.aggregate({ where: { status: OPEN }, _sum: { amount: true }, _count: true }),
    // المستحقات across the platform: delivered, priced, not yet settled — the
    // same definition `partnerDues` applies per partner.
    prisma.order.aggregate({
      where: unsettledOrderWhere(),
      _sum: { totalAmount: true },
      _count: true,
    }),
  ]);

  const { items, page } = toPage(partners, limit);

  // One grouped query for the page's partners, not one per row.
  const debts = await prisma.debt.groupBy({
    by: ["partnerId"],
    where: { status: OPEN, partnerId: { in: items.map((p) => p.id) } },
    _sum: { amount: true },
  });
  const debtBy = new Map(debts.map((d) => [d.partnerId, d._sum.amount]));
  const zero = new Prisma.Decimal(0);

  return okList(
    items.map((p) => ({
      id: p.id,
      partnerId: p.id,
      partner: { id: p.id, name: p.name, type: p.type },
      ownedComplex: p.ownedComplex?.name ?? null,
      balance: p.wallet?.balance ?? zero,
      totalEarnings: p.wallet?.totalEarnings ?? zero,
      openDebts: debtBy.get(p.id) ?? zero,
    })),
    page,
    {
      requestId,
      summary: {
        wallets: totals._count,
        balance: totals._sum.balance ?? zero,
        earnings: totals._sum.totalEarnings ?? zero,
        // Reported as a positive magnitude: "this much is owed back to Warid".
        overdrafts: (overdrafts._sum.balance ?? zero).negated(),
        overdraftCount: overdrafts._count,
        openDebts: debtTotals._sum.amount ?? zero,
        openDebtCount: debtTotals._count,
        dues: dues._sum.totalAmount ?? zero,
        duesOrders: dues._count,
      },
    }
  );
});

export { listQuerySchema };
