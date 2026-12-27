import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";

/**
 * GET /api/v1/me/wallet — the signed-in patient's balance and movements.
 *
 * GLOBAL, not channel-scoped: one balance, spendable inside سند and outside it.
 * That is why `PatientTransaction` carries an optional `orderId` — the order it
 * paid for knows its own `source`, so a movement can be traced back to the
 * storefront that produced it without the wallet itself being split in two.
 *
 * Scoped to `identity.userId` and never to a client-supplied id: this is the
 * exact shape of route where "authenticated" was previously mistaken for
 * "authorised".
 *
 * Read-only, and that is a correctness point rather than a style one: a GET
 * that creates rows meant two simultaneous loads raced to insert the same
 * wallet and the loser returned 409 to a page that was only trying to display
 * a balance. A patient with no wallet yet simply has zero and no movements —
 * the row is created by the first thing that actually puts money in it.
 */

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const GET = withAuth({}, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { limit } = parseQuery(req.nextUrl.searchParams, querySchema);

  const wallet = await prisma.patientWallet.findUnique({
    where: { userId: identity.userId },
    select: { id: true, balance: true },
  });

  // `null`, not 0: a patient with no wallet row has an UNKNOWN balance, not a
  // zero one, and the screen must be able to tell those apart — 0 is itself a
  // real balance a real wallet can hold.
  if (!wallet) return ok({ balance: null, transactions: [], totals: { credit: 0, debit: 0 } }, { requestId });

  const transactions = await prisma.patientTransaction.findMany({
    where: { walletId: wallet.id },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      amount: true,
      type: true,
      reason: true,
      description: true,
      createdAt: true,
      // `source` is what makes a single wallet legible across both storefronts.
      order: { select: { id: true, orderNumber: true, serviceType: true, source: true } },
    },
  });

  // Lifetime totals from the DATABASE, over every movement. The screen used
  // to fold the `transactions` array above — which is capped at `limit` (50 by
  // default) — and print the result under «إجمالي الإيداعات» / «إجمالي
  // المصروفات». Those labels claim a lifetime total, so on the 51st movement
  // the tiles would silently start understating it with no sign anything was
  // missing.
  //
  // A refund is money coming BACK, not a deposit: it is netted off what was
  // spent instead. Counted as a credit, a cancelled 25,000 booking raised both
  // tiles by 25,000 — «إيداعات» and «مصروفات» — though the patient neither put
  // money in nor spent any.
  const sums = await prisma.patientTransaction.groupBy({
    by: ["type", "reason"],
    where: { walletId: wallet.id },
    _sum: { amount: true },
  });
  const sumOf = (pred: (r: (typeof sums)[number]) => boolean) =>
    sums.filter(pred).reduce((a, r) => a + Number(r._sum.amount ?? 0), 0);
  const refunds = sumOf((r) => r.type === "CREDIT" && r.reason === "REFUND");
  const totals = {
    credit: sumOf((r) => r.type === "CREDIT") - refunds,
    debit: sumOf((r) => r.type === "DEBIT") - refunds,
  };

  return ok({ balance: wallet.balance, transactions, totals }, { requestId });
});

export { querySchema as myWalletQuerySchema };
