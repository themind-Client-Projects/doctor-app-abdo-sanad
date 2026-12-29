import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { PROVIDER_SLOTS_IN_PRECEDENCE } from "@/lib/order-slots";
import { MEMBERSHIP_PAYMENT_TEXT, MEMBERSHIP_REFUND_TEXT } from "@/server/services/membership";

/**
 * The owner's money and rankings — ONE definition, read by الرئيسية and التقارير.
 *
 * Four panels of the home screen each called something «إيراد» and summed a
 * different thing: settled orders, completed orders, every order ever created
 * including cancelled ones. Money here is always a SETTLED settlement, on the
 * Baghdad day it was settled; what a reversal took back is not in it.
 *
 * Packages sold are their own line. They are paid to Warid outside the
 * commission engine, so they belong in neither «الإيرادات» nor «صافي الأرباح».
 */

/** Either side open: no `from` means from the first day, no `to` means until now. */
export type Period = { from?: Date | null; to?: Date | null };

/** The columns are `timestamp` holding UTC; a bare Date would be read in the
 *  session's timezone. */
const utc = (d: Date) => Prisma.sql`${d.toISOString().slice(0, 23)}::timestamp`;

const within = (column: Prisma.Sql, { from, to }: Period) =>
  Prisma.sql`${from ? Prisma.sql`AND ${column} >= ${utc(from)}` : Prisma.empty} ${
    to ? Prisma.sql`AND ${column} <= ${utc(to)}` : Prisma.empty
  }`;

/** The same period as a Prisma filter. */
export const periodWhere = ({ from, to }: Period) =>
  from || to ? { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } : undefined;

const settledIn = (p: Period) =>
  Prisma.sql`s.status = 'SETTLED' ${within(Prisma.sql`s."settledAt"`, p)}`;

export type MoneyRow = { key: string; revenue: number; orders: number };

const moneyRows = (rows: { key: string; revenue: Prisma.Decimal | null; orders: number }[]): MoneyRow[] =>
  rows.map((r) => ({ key: r.key, revenue: Number(r.revenue ?? 0), orders: Number(r.orders) }));

export async function settledMoney(period: Period) {
  const settledAt = periodWhere(period);
  const where: Prisma.OrderSettlementWhereInput = { status: "SETTLED", ...(settledAt ? { settledAt } : {}) };
  const bought = periodWhere(period);

  const [total, profit, byService, byChannel, byDay, packages] = await Promise.all([
    prisma.orderSettlement.aggregate({ where, _sum: { totalAmount: true }, _count: true }),
    prisma.settlementShare.aggregate({
      where: { party: "WARID", settlement: where },
      _sum: { amount: true },
    }),
    prisma.$queryRaw<{ key: string; revenue: Prisma.Decimal; orders: number }[]>`
      SELECT o."serviceType"::text AS key, SUM(s."totalAmount") AS revenue, COUNT(*)::int AS orders
      FROM "OrderSettlement" s JOIN "Order" o ON o.id = s."orderId"
      WHERE ${settledIn(period)} GROUP BY 1 ORDER BY 2 DESC`,
    prisma.$queryRaw<{ key: string; revenue: Prisma.Decimal; orders: number }[]>`
      SELECT o.source::text AS key, SUM(s."totalAmount") AS revenue, COUNT(*)::int AS orders
      FROM "OrderSettlement" s JOIN "Order" o ON o.id = s."orderId"
      WHERE ${settledIn(period)} GROUP BY 1 ORDER BY 2 DESC`,
    // Baghdad's calendar day: UTC+3 all year.
    prisma.$queryRaw<{ key: string; revenue: Prisma.Decimal; orders: number }[]>`
      SELECT to_char(s."settledAt" + interval '3 hours', 'YYYY-MM-DD') AS key,
             SUM(s."totalAmount") AS revenue, COUNT(*)::int AS orders
      FROM "OrderSettlement" s
      WHERE ${settledIn(period)} GROUP BY 1 ORDER BY 1`,
    Promise.all([prisma.membership.count({ where: bought ? { createdAt: bought } : {} }), packagesReceived(period)]),
  ]);

  return {
    revenue: Number(total._sum.totalAmount ?? 0),
    settlements: total._count,
    profit: Number(profit._sum.amount ?? 0),
    byService: moneyRows(byService),
    byChannel: moneyRows(byChannel),
    byDay: moneyRows(byDay),
    packages: { sold: packages[0], revenue: Number(packages[1]) },
  };
}

/**
 * What packages brought in, from the patients' ledger: a refund on «إنهاء» comes
 * back out of it, and a renewal counts in the month it was paid. The price on
 * the membership's row shows neither, so the home page and the reports named a
 * larger figure than «العضويات» did.
 */
export async function packagesReceived(period: Period): Promise<Prisma.Decimal> {
  const createdAt = periodWhere(period);
  // Limited to patients who hold or held a membership.
  const where = {
    wallet: { user: { memberships: { some: {} } } },
    orderId: null,
    ...(createdAt ? { createdAt } : {}),
  } satisfies Prisma.PatientTransactionWhereInput;
  const [paid, refunded] = await Promise.all([
    prisma.patientTransaction.aggregate({
      where: { ...where, type: "DEBIT", description: { startsWith: MEMBERSHIP_PAYMENT_TEXT } },
      _sum: { amount: true },
    }),
    prisma.patientTransaction.aggregate({
      where: { ...where, type: "CREDIT", reason: "REFUND", description: { startsWith: MEMBERSHIP_REFUND_TEXT } },
      _sum: { amount: true },
    }),
  ]);
  const zero = new Prisma.Decimal(0);
  return (paid._sum.amount ?? zero).minus(refunded._sum.amount ?? zero);
}

/** What a partner took home from settled orders — reversed ones excluded. */
export async function topEarners(period: Period, take = 5) {
  const settledAt = periodWhere(period);
  const rows = await prisma.settlementShare.groupBy({
    by: ["partnerId"],
    where: {
      party: { in: ["PARTNER", "COMPLEX"] },
      partnerId: { not: null },
      settlement: { status: "SETTLED", ...(settledAt ? { settledAt } : {}) },
    },
    _sum: { amount: true },
    orderBy: { _sum: { amount: "desc" } },
    take,
  });
  const partners = await prisma.partner.findMany({
    where: { id: { in: rows.map((r) => r.partnerId!) } },
    select: { id: true, name: true, type: true },
  });
  const byId = new Map(partners.map((p) => [p.id, p]));
  return rows.map((r) => ({
    partnerId: r.partnerId!,
    name: byId.get(r.partnerId!)?.name ?? null,
    type: byId.get(r.partnerId!)?.type ?? null,
    revenue: Number(r._sum.amount ?? 0),
  }));
}

export type Ranked = { id: string; name: string; rating: number; completedOrders: number };

/** Every assignment column, so a partner is credited whichever one they fill. */
const SLOTS = Prisma.join(PROVIDER_SLOTS_IN_PRECEDENCE.map((s) => Prisma.raw(`o."${s}"`)));

const completedIn = (p: Period) =>
  Prisma.sql`o.status = 'COMPLETED' AND o."deletedAt" IS NULL ${within(Prisma.sql`o."createdAt"`, p)}`;

/**
 * Best of one kind: orders placed in the period and completed, then rating.
 *
 * Only partners a patient can reach today, and only those with an order to
 * show for it — a list of zeros in no particular order was being called «أفضل».
 * This replaced `Partner.totalTasks`, a number the seed invented.
 */
export async function rankPartners(type: "DOCTOR" | "LAB" | "PHARMACY", period: Period, take = 10) {
  const rows = await prisma.$queryRaw<{ id: string; name: string; rating: number; orders: number }[]>`
    SELECT p.id, p.name, p.rating, COUNT(o.id)::int AS orders
    FROM "Partner" p
    JOIN "User" u ON u.id = p."userId" AND u."isActive" AND u."deletedAt" IS NULL
    JOIN "Order" o ON p.id IN (${SLOTS}) AND ${completedIn(period)}
    WHERE p.type = ${type}::"UserRole" AND p.status = 'ACTIVE' AND p."deletedAt" IS NULL
    GROUP BY p.id, p.name, p.rating
    ORDER BY orders DESC, p.rating DESC, p.name
    LIMIT ${take}`;
  return rows.map((r): Ranked => ({ id: r.id, name: r.name, rating: r.rating, completedOrders: Number(r.orders) }));
}

/** Best complexes: completed orders that came through a complex and were served
 *  by one of its members. The rating is of those orders. */
export async function rankComplexes(period: Period, take = 10) {
  const rows = await prisma.$queryRaw<{ id: string; name: string; rating: number | null; orders: number }[]>`
    SELECT c.id, c.name, COUNT(DISTINCT o.id)::int AS orders,
           (SELECT ROUND(AVG(f.rating), 2)::float FROM "PatientFeedback" f
            WHERE f."orderId" = ANY(ARRAY_AGG(DISTINCT o.id))) AS rating
    FROM "MedicalComplex" c
    JOIN "Partner" owner ON owner.id = c."partnerId" AND owner.status = 'ACTIVE' AND owner."deletedAt" IS NULL
    JOIN "Partner" m ON m."complexId" = c.id OR m.id = c."partnerId"
    JOIN "Order" o ON o.source = 'COMPLEX' AND m.id IN (${SLOTS}) AND ${completedIn(period)}
    WHERE c."deletedAt" IS NULL
    GROUP BY c.id, c.name
    ORDER BY orders DESC, rating DESC NULLS LAST, c.name
    LIMIT ${take}`;
  return rows.map((r): Ranked => ({ id: r.id, name: r.name, rating: r.rating ?? 0, completedOrders: Number(r.orders) }));
}

/**
 * How many orders each of these partners has completed — «مهمة منجزة» beside
 * their name. It printed `Partner.totalTasks`, which only the seed ever wrote:
 * one doctor showed 402 with not a single order behind it.
 */
export async function completedOrdersOf(partnerIds: string[]): Promise<Map<string, number>> {
  if (partnerIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ id: string; orders: number }[]>`
    SELECT p.id, COUNT(o.id)::int AS orders
    FROM "Partner" p
    JOIN "Order" o ON p.id IN (${SLOTS}) AND o.status = 'COMPLETED' AND o."deletedAt" IS NULL
    WHERE p.id IN (${Prisma.join(partnerIds)})
    GROUP BY p.id`;
  return new Map(rows.map((r) => [r.id, Number(r.orders)]));
}
