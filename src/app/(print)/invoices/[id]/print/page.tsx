import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { pageIdentity } from "@/lib/api-auth";
import { prisma } from "@/lib/prisma";
import { isPlatformRole } from "@/lib/roles";
import { formatCurrency, formatDate } from "@/lib/format";
import { INVOICE_STATE_LABELS, invoiceNumber, invoiceState } from "@/lib/ledger";
import { PARTNER_TYPE_LABELS, labelOf } from "@/lib/labels";
import { PageActions } from "@/components/features/referrals/page-actions";
import { PrintButton } from "@/components/features/referrals/print-button";
import { publicPhone } from "@/lib/phone";

/**
 * فاتورة — the paper the owner hands a partner, and the partner's own copy.
 *
 * Outside the /admin and /dashboard trees so no sidebar is printed, and so
 * outside the proxy's matcher: who may read it is decided here — the platform,
 * or the partner it was issued to. Anyone else gets the same «not found» as a
 * wrong id.
 */

export const metadata: Metadata = { title: "فاتورة", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function PrintInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await pageIdentity();
  if (!user) notFound();

  const invoice = await prisma.invoice.findFirst({
    where: { id, ...(isPlatformRole(user.role) ? {} : { partnerId: user.partnerId ?? "" }) },
    include: { partner: { select: { name: true, type: true, phone: true, address: true } } },
  });
  if (!invoice) notFound();

  const state = INVOICE_STATE_LABELS[invoiceState(invoice)];

  return (
    <div className="mx-auto max-w-[820px] px-4 py-6 print:px-0 print:py-0">
      <div className="mb-4 flex items-center justify-between print:hidden">
        <h1 className="text-lg font-bold text-foreground">فاتورة {invoiceNumber(invoice.seq)}</h1>
        <PageActions>
          <PrintButton />
        </PageActions>
      </div>

      <article className="rounded-2xl border border-border bg-card p-8 text-foreground shadow-sm print:rounded-none print:border-0 print:p-0 print:shadow-none">
        <header className="flex items-start justify-between gap-6 border-b-2 border-foreground/80 pb-4">
          <div>
            <p className="text-2xl font-bold">وريد</p>
            <p className="mt-0.5 text-sm text-muted-foreground">فاتورة على شريك</p>
          </div>
          <div className="text-end">
            <p className="font-mono text-lg font-bold">
              <bdi>{invoiceNumber(invoice.seq)}</bdi>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">تاريخ الإصدار: {formatDate(invoice.createdAt)}</p>
            <p className="mt-1 text-sm font-semibold">{state.label}</p>
          </div>
        </header>

        <section className="mt-6">
          <p className="text-xs text-muted-foreground">إلى</p>
          <p className="text-lg font-semibold">{invoice.partner.name}</p>
          <p className="text-sm text-muted-foreground">
            {[labelOf(PARTNER_TYPE_LABELS, invoice.partner.type), invoice.partner.address].filter(Boolean).join(" — ")}
          </p>
          <p className="text-sm text-muted-foreground">
            <bdi>{publicPhone(invoice.partner.phone)}</bdi>
          </p>
        </section>

        <table className="mt-6 w-full text-sm">
          <thead>
            <tr className="border-b border-border text-xs text-muted-foreground">
              <th className="py-2 text-start font-medium">البيان</th>
              <th className="py-2 text-end font-medium">المبلغ</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-border">
              <td className="py-3">{invoice.reason ?? "—"}</td>
              <td className="py-3 text-end tabular-nums">{formatCurrency(invoice.amount.toString())}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td className="py-3 font-bold">الإجمالي</td>
              <td className="py-3 text-end text-lg font-bold tabular-nums">
                {formatCurrency(invoice.amount.toString())}
              </td>
            </tr>
          </tfoot>
        </table>

        <p className="mt-6 text-sm">
          تاريخ الاستحقاق: <span className="font-semibold">{formatDate(invoice.dueDate)}</span>
          {invoice.paidAt ? <> — دُفعت في {formatDate(invoice.paidAt)}</> : null}
        </p>
      </article>
    </div>
  );
}
