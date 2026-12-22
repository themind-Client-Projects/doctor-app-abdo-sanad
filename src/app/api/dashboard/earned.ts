import { prisma } from "@/lib/prisma";

/**
 * What a partner earned since `from`: settlement shares — credits tied to an
 * order — net of their reversals, the debits tied to an order.
 *
 * A top-up, a payout and a debt taken from the balance carry no order and are
 * not earnings either way. The home card summed every CREDIT instead, so an
 * advance of 100,000 read as «الأرباح 132,900» beside an earnings panel and a
 * finance page that both said 32,900.
 */
export async function earnedSince(partnerId: string | null, from: Date): Promise<number> {
  if (!partnerId) return 0;
  const rows = await prisma.transaction.groupBy({
    by: ["type"],
    where: { wallet: { partnerId }, orderId: { not: null }, createdAt: { gte: from } },
    _sum: { amount: true },
  });
  const sum = (type: "CREDIT" | "DEBIT") => Number(rows.find((r) => r.type === type)?._sum.amount ?? 0);
  return sum("CREDIT") - sum("DEBIT");
}
