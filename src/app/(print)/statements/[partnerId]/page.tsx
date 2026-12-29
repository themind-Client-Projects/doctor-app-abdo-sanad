import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Prisma } from "@prisma/client";
import { pageIdentity } from "@/lib/api-auth";
import { prisma } from "@/lib/prisma";
import { windowEndIso, windowStartIso } from "@/lib/date-window";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/format";
import { TRANSACTION_KIND_LABELS, movementText, type TransactionKind } from "@/lib/ledger";
import { PARTNER_TYPE_LABELS, TRANSACTION_TYPE_LABELS, labelOf } from "@/lib/labels";
import { PageActions } from "@/components/features/referrals/page-actions";
import { PrintButton } from "@/components/features/referrals/print-button";

/**
 * كشف حساب شريك — every movement on one wallet, with the balance after each.
 *
 * Whole, not a page of it: a statement that stops at a hundred rows is not one.
 * The opening balance is worked back from the wallet's own balance, so the last
 * line always agrees with «الرصيد» on the owner's screen.
 *
 * Read by the owner, or by the partner whose account it is.
 */

export const metadata: Metadata = { title: "كشف حساب", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ partnerId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const day = (value: string | string[] | undefined) =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) ? value : null;

export default async function StatementPage({ params, searchParams }: Props) {
  const { partnerId } = await params;
  const query = await searchParams;
  const user = await pageIdentity();
  if (!user) notFound();
  if (user.role !== "SUPER_ADMIN" && (!user.partnerId || user.partnerId !== partnerId)) notFound();

  const from = day(query.from);
  const to = day(query.to);

  const partner = await prisma.partner.findUnique({
    where: { id: partnerId },
    select: { name: true, type: true, phone: true, wallet: { select: { id: true, balance: true } } },
  });
  if (!partner) notFound();

  const rows = partner.wallet
    ? await prisma.transaction.findMany({
        where: {
          walletId: partner.wallet.id,
          ...(from ? { createdAt: { gte: new Date(windowStartIso(from)) } } : {}),
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true, amount: true, type: true, kind: true, description: true, createdAt: true,
          order: { select: { orderNumber: true } },
        },
      })
    : [];

  const signed = (r: (typeof rows)[number]) => (r.type === "CREDIT" ? r.amount : r.amount.negated());
  const zero = new Prisma.Decimal(0);
  // From today backwards, so it is exact even where an old row is missing.
  let running = (partner.wallet?.balance ?? zero).minus(rows.reduce((sum, r) => sum.plus(signed(r)), zero));
  const opening = running;
  const end = to ? new Date(windowEndIso(to)) : null;
  const lines = rows
    .filter((r) => !end || r.createdAt <= end)
    .map((r) => {
      running = running.plus(signed(r));
      return { ...r, after: running };
    });
  const total = (type: string) => lines.filter((l) => l.type === type).reduce((sum, l) => sum.plus(l.amount), zero);

  return (
    <div className="mx-auto max-w-[900px] px-4 py-6 print:px-0 print:py-0">
      <div className="mb-4 flex items-center justify-between print:hidden">
        <h1 className="text-lg font-bold text-foreground">كشف حساب — {partner.name}</h1>
        <PageActions>
          <PrintButton />
        </PageActions>
      </div>

      <article className="rounded-2xl border border-border bg-card p-6 text-foreground shadow-sm print:rounded-none print:border-0 print:p-0 print:shadow-none">
        <header className="flex items-start justify-between gap-6 border-b-2 border-foreground/80 pb-4">
          <div>
            <p className="text-xl font-bold">{partner.name}</p>
            <p className="text-sm text-muted-foreground">{labelOf(PARTNER_TYPE_LABELS, partner.type)}</p>
          </div>
          <div className="text-end text-sm">
            <p className="font-bold">كشف حساب</p>
            <p className="text-muted-foreground">
              {from || to
                ? `${from ? `من ${formatDate(windowStartIso(from))}` : ""} ${to ? `إلى ${formatDate(windowEndIso(to))}` : ""}`
                : "منذ البداية"}
            </p>
          </div>
        </header>

        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          {[
            ["رصيد البداية", opening],
            ["إيداعات", total("CREDIT")],
            ["سحوبات", total("DEBIT")],
            ["رصيد النهاية", running],
          ].map(([label, value]) => (
            <div key={String(label)} className="rounded-xl border border-border p-3">
              <dt className="text-xs text-muted-foreground">{String(label)}</dt>
              <dd className="mt-0.5 font-bold tabular-nums">{formatCurrency(String(value))}</dd>
            </div>
          ))}
        </dl>

        {lines.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">لا حركات في هذه الفترة</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="mt-5 w-full min-w-[560px] text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  {["التاريخ", "البيان", "الطلب", "المبلغ", "الرصيد"].map((h, i) => (
                    <th key={h} className={`py-2 font-medium ${i > 2 ? "text-end" : "text-start"}`}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {lines.map((l) => (
                  <tr key={l.id} className="break-inside-avoid">
                    <td className="whitespace-nowrap py-2">{formatDateTime(l.createdAt)}</td>
                    <td className="py-2">
                      {movementText(l.description) ??
                        (l.kind ? TRANSACTION_KIND_LABELS[l.kind as TransactionKind] : labelOf(TRANSACTION_TYPE_LABELS, l.type))}
                    </td>
                    <td className="whitespace-nowrap py-2">
                      <bdi>{l.order?.orderNumber ?? "—"}</bdi>
                    </td>
                    <td className="whitespace-nowrap py-2 text-end tabular-nums">
                      {l.type === "CREDIT" ? "+" : "−"} {formatCurrency(l.amount.toString())}
                    </td>
                    <td className="whitespace-nowrap py-2 text-end font-semibold tabular-nums">
                      {formatCurrency(l.after.toString())}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </article>
    </div>
  );
}
