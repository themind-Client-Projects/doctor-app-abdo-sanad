import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { keysetArgs, okList, toPage } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import { PROVIDER_SLOTS_IN_PRECEDENCE } from "@/lib/order-slots";
import { unsettledOrderWhere } from "@/server/services/commission";
import { searchPartnerIds } from "@/server/services/search-ids";

/**
 * GET /api/settlements — the money the commission engine has and has not moved.
 *
 * Settlement ran only as a best-effort step at the end of `POST /complete`, and
 * the only notice that it had failed was a toast on whoever happened to be
 * looking. Retry (`POST /api/orders/[id]/settle`) and reversal (`DELETE`) both
 * existed and nothing in the app called either one, so a settlement that failed
 * stayed failed: the order was delivered, the patient had paid, and no partner
 * was ever credited. The only figure anywhere was an aggregate tile of
 * «المستحقات» — a single number with no way to see or act on what was inside it.
 *
 * Two views over the same money:
 *
 *  - `pending` — delivered, priced, and not paid out. `unsettledOrderWhere` is
 *    the engine's own settleable rule, so every row here is an order the retry
 *    button can actually act on.
 *  - `history` — the settlements that did run, including reversed ones, which
 *    are the audit trail of money that was taken back.
 *
 * OPERATIONS, matching `POST /api/orders/[id]/settle`: whoever may retry a
 * settlement must be able to see which ones need retrying. Reversal is the
 * discretionary act and stays ADMIN, on its own endpoint.
 */

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const querySchema = z.object({
  view: z.enum(["pending", "history"]).default("pending"),
  /** Patient, order number or partner. */
  q: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(80).optional()),
  /** `pending` only — ready to settle, waiting for its cash, or clawed back. */
  state: z.preprocess(emptyToUndefined, z.enum(["ready", "uncollected", "reversed"]).optional()),
  /** `history` only — narrow to live or reversed settlements. */
  status: z.preprocess(emptyToUndefined, z.enum(["SETTLED", "REVERSED"]).optional()),
  /** `history` only — inclusive bounds on when it was settled. */
  from: z.preprocess(emptyToUndefined, z.coerce.date().optional()),
  to: z.preprocess(emptyToUndefined, z.coerce.date().optional()),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const PROVIDER_INCLUDE = { select: { id: true, name: true, type: true } } as const;

type AssignedPartner = { id: string; name: string; type: string } | null;

/**
 * The partner this order would pay out to, resolved in the same precedence the
 * engine uses — so the row names the partner who is actually waiting for the
 * money, not whichever slot happens to be filled.
 */
function providerOf(order: Record<string, unknown>): AssignedPartner {
  for (const slot of PROVIDER_SLOTS_IN_PRECEDENCE) {
    // `assignedLabId` → `assignedLab`.
    const relation = slot.replace(/Id$/, "");
    const partner = order[relation] as AssignedPartner | undefined;
    if (partner) return partner;
  }
  return null;
}

export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { view, q, state, status, from, to, cursor, limit } = parseQuery(req.nextUrl.searchParams, querySchema);

  const keyset = keysetArgs(cursor, limit);
  const partnerIds = (await searchPartnerIds(q)) ?? [];
  /** The order's own patient or number. */
  const orderText: Prisma.OrderWhereInput[] = q
    ? [
        { patientName: { contains: q, mode: "insensitive" } },
        { orderNumber: { contains: q, mode: "insensitive" } },
      ]
    : [];

  if (view === "pending") {
    const UNCOLLECTED: Prisma.OrderWhereInput = { paymentStatus: { not: "PAID" } };
    const REVERSED: Prisma.OrderWhereInput = { orderSettlement: { status: "REVERSED" } };
    const all = unsettledOrderWhere();
    const where = unsettledOrderWhere({
      AND: [
        ...(q
          ? [{ OR: [...orderText, ...PROVIDER_SLOTS_IN_PRECEDENCE.map((slot) => ({ [slot]: { in: partnerIds } }))] }]
          : []),
        ...(state === "ready" ? [{ paymentStatus: "PAID" as const }] : []),
        ...(state === "uncollected" ? [UNCOLLECTED] : []),
        ...(state === "reversed" ? [REVERSED] : []),
      ],
    });
    // The tiles describe everything unsettled, whatever the table is filtered to.
    const [orders, totals, uncollected, reversedCount] = await Promise.all([
      prisma.order.findMany({
        where: keyset.where ? { AND: [where, keyset.where] } : where,
        orderBy: keyset.orderBy,
        take: keyset.take,
        select: {
          id: true,
          orderNumber: true,
          patientName: true,
          serviceType: true,
          totalAmount: true,
          currency: true,
          paymentStatus: true,
          createdAt: true,
          assignedDoctor: PROVIDER_INCLUDE,
          assignedLab: PROVIDER_INCLUDE,
          assignedPharmacy: PROVIDER_INCLUDE,
          assignedRadiology: PROVIDER_INCLUDE,
          assignedNurse: PROVIDER_INCLUDE,
          assignedDriver: PROVIDER_INCLUDE,
          // A row with a reversal behind it is money that was clawed back, not
          // a settlement that never ran. The two look identical in a list of
          // "unsettled" orders and mean opposite things.
          orderSettlement: { select: { status: true, reversedAt: true } },
        },
      }),
      prisma.order.aggregate({ where: all, _sum: { totalAmount: true }, _count: true }),
      prisma.order.aggregate({ where: { AND: [all, UNCOLLECTED] }, _sum: { totalAmount: true }, _count: true }),
      prisma.order.count({ where: { AND: [all, REVERSED] } }),
    ]);

    const { items, page } = toPage(orders, limit);

    return okList(
      items.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        patientName: o.patientName,
        serviceType: o.serviceType,
        totalAmount: o.totalAmount,
        currency: o.currency,
        paymentStatus: o.paymentStatus,
        createdAt: o.createdAt,
        provider: providerOf(o),
        reversedAt: o.orderSettlement?.reversedAt ?? null,
      })),
      page,
      {
        requestId,
        summary: {
          orders: totals._count,
          amount: totals._sum.totalAmount ?? new Prisma.Decimal(0),
          uncollected: uncollected._count,
          uncollectedAmount: uncollected._sum.totalAmount ?? new Prisma.Decimal(0),
          reversed: reversedCount,
        },
      }
    );
  }

  const where: Prisma.OrderSettlementWhereInput = {
    ...(status ? { status } : {}),
    ...(from || to ? { settledAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
    ...(q ? { OR: [{ order: { OR: orderText } }, { shares: { some: { partnerId: { in: partnerIds } } } }] } : {}),
  };
  const [settlements, settled, reversed] = await Promise.all([
    prisma.orderSettlement.findMany({
      where: keyset.where ? { AND: [where, keyset.where] } : where,
      orderBy: keyset.orderBy,
      take: keyset.take,
      include: {
        shares: { select: { party: true, partnerId: true, percentage: true, amount: true } },
        order: {
          select: { id: true, orderNumber: true, patientName: true, serviceType: true },
        },
      },
    }),
    prisma.orderSettlement.aggregate({
      where: { status: "SETTLED" },
      _sum: { totalAmount: true },
      _count: true,
    }),
    prisma.orderSettlement.aggregate({
      where: { status: "REVERSED" },
      _sum: { totalAmount: true },
      _count: true,
    }),
  ]);

  const { items, page } = toPage(settlements, limit);

  // A share names its partner by id only, and «الشريك 12,000» does not say who.
  const payees = await prisma.partner.findMany({
    where: { id: { in: items.flatMap((s) => s.shares.flatMap((x) => x.partnerId ?? [])) } },
    select: { id: true, name: true },
  });
  const nameOf = new Map(payees.map((p) => [p.id, p.name]));

  const rows = items.map((s) => ({
    ...s,
    shares: s.shares.map((x) => ({ ...x, partnerName: x.partnerId ? (nameOf.get(x.partnerId) ?? null) : null })),
  }));

  return okList(rows, page, {
    requestId,
    summary: {
      settledCount: settled._count,
      settledAmount: settled._sum.totalAmount ?? new Prisma.Decimal(0),
      reversedCount: reversed._count,
      reversedAmount: reversed._sum.totalAmount ?? new Prisma.Decimal(0),
    },
  });
});

export { querySchema };
