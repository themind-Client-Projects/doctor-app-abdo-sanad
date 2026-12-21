import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { partnerDues } from "@/server/services/partner-wallet";

type Ctx = { params: Promise<{ partnerId: string }> };

/**
 * GET /api/wallets/[partnerId] — the six figures the owner's screen promises.
 *
 *   الرصيد      Wallet.balance — held for the partner now
 *   المستحقات   delivered, priced, unsettled work — see `partnerDues`
 *   الأرباح     Wallet.totalEarnings — credited only by settlement
 *   المحوَّل     money handed to the partner, and only that
 *   الفواتير    open invoices raised against the partner
 *   الديون      open debts the partner owes the platform
 *
 * The three lists are their own endpoints, each paged.
 */
export const GET = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { partnerId } = await params;

  const partner = await prisma.partner.findUnique({
    where: { id: partnerId },
    select: { id: true, name: true, type: true, phone: true, wallet: true },
  });
  if (!partner) return fail(ErrorCode.NOT_FOUND, 404, "الشريك غير موجود", { requestId });
  // No wallet yet is a zero balance, not an error: the partner may owe money.
  const { wallet, ...who } = partner;

  const OPEN = { notIn: ["paid", "cancelled"] };

  const [dues, paidOut, openInvoices, openDebts, overdueDebts] = await Promise.all([
    partnerDues(partnerId),
    prisma.transaction.aggregate({
      // Every DEBIT was summed, so an order's reversed share and a debt taken
      // from the balance both read as money handed over. A DEBIT of no kind is
      // an old hand-made transfer: the other two were named by the backfill.
      where: { wallet: { partnerId }, type: "DEBIT", OR: [{ kind: "PAYOUT" }, { kind: null }] },
      _sum: { amount: true },
    }),
    prisma.invoice.aggregate({ where: { partnerId, status: OPEN }, _sum: { amount: true }, _count: true }),
    prisma.debt.aggregate({ where: { partnerId, status: OPEN }, _sum: { amount: true }, _count: true }),
    prisma.debt.count({ where: { partnerId, status: OPEN, dueDate: { lt: new Date() } } }),
  ]);

  const zero = new Prisma.Decimal(0);

  return ok(
    {
      partner: who,
      figures: {
        balance: wallet?.balance ?? zero,
        dues,
        earnings: wallet?.totalEarnings ?? zero,
        paidOut: paidOut._sum.amount ?? zero,
        openInvoices: { amount: openInvoices._sum.amount ?? zero, count: openInvoices._count },
        openDebts: { amount: openDebts._sum.amount ?? zero, count: openDebts._count, overdue: overdueDebts },
      },
    },
    { requestId }
  );
});
