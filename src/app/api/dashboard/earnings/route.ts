import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, isPlatformRole, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { invoiceNumber, invoiceState } from "@/lib/ledger";
import { startOfBaghdadDay, startOfBaghdadMonth } from "@/lib/time";
import { orderScopeFor } from "@/lib/order-slots";
import { unsettledOrderWhere } from "@/server/services/commission";
import { debtState } from "@/server/services/partner-wallet";

const D = Prisma.Decimal;

/**
 * GET /api/dashboard/earnings — what this partner has actually been paid.
 *
 * This returned `{ today: 0, month: 0, upcoming: 0 }` — hardcoded, with a TODO.
 * A partner opening their finance screen saw three confident zeros next to a
 * currency, indistinguishable from "you earned nothing". The figures now come
 * from the wallet ledger, which is the only record that decides what a partner
 * is owed.
 *
 * `balance` is the wallet's own figure and `today`/`month` are sums over its
 * CREDIT rows — the same ledger, so they cannot disagree.
 *
 * `upcoming` is deliberately NOT `Wallet.pendingAmount`: that column is a
 * number nothing maintains. It is counted from the orders this partner has
 * delivered that carry an amount and have not yet settled — money genuinely
 * still owed.
 */
export const GET = withAuth({ roles: ROLES.STAFF }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;

  // A platform role has no wallet of its own; the screen is a partner's.
  if (isPlatformRole(identity.role) || !identity.partnerId) {
    return ok(
      {
        today: 0, month: 0, upcoming: 0, balance: 0, owedToApp: 0, owedOther: 0,
        debts: [], invoices: [], currency: "د.ع", hasWallet: false,
      },
      { requestId }
    );
  }

  // #39 — «مبالغ مستحقة للتطبيق بذمتك من التحصيل النقدي»: the cash a nurse or
  // driver collected on «مكتمل» (#38) and has not yet handed back. Only debts
  // that came from a collection (they carry the order). One the admin recorded
  // by hand is not «من التحصيل النقدي», so it is its own figure — it holds up
  // a payout just the same, and the provider could not see it anywhere.
  // Read before the wallet: a collection whose settlement failed has a debt
  // and no wallet yet, and the provider must still see what they hold.
  const mine = { partnerId: identity.partnerId };
  const OPEN = { notIn: ["paid", "cancelled"] };
  const [wallet, owed, byHand, debtRows, invoiceRows] = await Promise.all([
    prisma.wallet.findUnique({ where: mine, select: { id: true, balance: true } }),
    prisma.debt.aggregate({ where: { ...mine, orderId: { not: null }, status: OPEN }, _sum: { amount: true } }),
    prisma.debt.aggregate({ where: { ...mine, orderId: null, status: OPEN }, _sum: { amount: true } }),
    prisma.debt.findMany({
      where: { ...mine, status: OPEN },
      orderBy: { dueDate: "asc" },
      take: 100,
      select: { id: true, amount: true, reason: true, dueDate: true, status: true, orderId: true },
    }),
    prisma.invoice.findMany({
      where: mine,
      orderBy: { createdAt: "desc" },
      take: 100,
      select: { id: true, seq: true, amount: true, reason: true, dueDate: true, status: true, paidAt: true, createdAt: true },
    }),
  ]);
  const owedToApp = Number(owed._sum.amount ?? 0);
  const account = {
    owedToApp,
    owedOther: Number(byHand._sum.amount ?? 0),
    debts: debtRows.map((d) => ({ ...d, fromCash: d.orderId !== null, state: debtState(d) })),
    invoices: invoiceRows.map((i) => ({ ...i, number: invoiceNumber(i.seq), state: invoiceState(i) })),
  };

  if (!wallet) {
    return ok(
      { today: 0, month: 0, upcoming: 0, balance: 0, ...account, currency: "د.ع", hasWallet: false },
      { requestId }
    );
  }

  const dayStart = startOfBaghdadDay();
  const monthStart = startOfBaghdadMonth();

  // Earnings are settlement shares — credits tied to an order — net of their
  // reversals, the debits tied to an order. Every CREDIT was summed, so an
  // admin top-up counted as earnings and a reversed then re-settled order
  // counted twice («الشهر» 70,000 against a 35,000 balance). Payouts and debt
  // settlements carry no order and are not earnings either way.
  const earned = async (from: Date) => {
    const [credit, debit] = await Promise.all([
      prisma.transaction.aggregate({
        where: { walletId: wallet.id, type: "CREDIT", orderId: { not: null }, createdAt: { gte: from } },
        _sum: { amount: true },
      }),
      prisma.transaction.aggregate({
        where: { walletId: wallet.id, type: "DEBIT", orderId: { not: null }, createdAt: { gte: from } },
        _sum: { amount: true },
      }),
    ]);
    return { _sum: { amount: Number(credit._sum.amount ?? 0) - Number(debit._sum.amount ?? 0) } };
  };

  const [today, month, unsettled] = await Promise.all([
    earned(dayStart),
    earned(monthStart),
    // Delivered, priced, and not yet settled — the honest meaning of "owed".
    prisma.order.aggregate({
      where: unsettledOrderWhere(orderScopeFor(identity)),
      _sum: { totalAmount: true },
    }),
  ]);

  return ok(
    {
      today: Number(today._sum.amount ?? 0),
      month: Number(month._sum.amount ?? 0),
      // The gross value of unsettled work. The partner's share of it depends on
      // the commission rule that will apply, so this is labelled as the value
      // pending settlement rather than as a payout figure.
      upcoming: Number(new D(unsettled._sum.totalAmount ?? 0)),
      balance: Number(wallet.balance),
      ...account,
      currency: "د.ع",
      hasWallet: true,
    },
    { requestId }
  );
});
