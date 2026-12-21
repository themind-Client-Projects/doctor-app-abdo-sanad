"use client";

import { useMemo } from "react";
import { Coins, Printer, TrendingUp, Wallet as WalletIcon } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useServerList } from "@/hooks/use-server-list";
import { DataTable, type Column } from "@/components/data/data-table";
import { PageHeader, Pill, StatTile } from "@/components/data/crud-kit";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/format";
import { DEBT_STATE_LABELS, INVOICE_STATE_LABELS, type InvoiceState } from "@/lib/ledger";

// ─────────────────────────────────────────────────────────────
// المالية — every partner role links here and the page did not exist.
//
// Its endpoint returned `{today: 0, month: 0, upcoming: 0}` hardcoded, so even
// once built it would have shown three confident zeros. Both are real now: the
// figures come from the wallet ledger, and the movements below are the rows
// that produced them.
// ─────────────────────────────────────────────────────────────

type Earnings = {
  today: number;
  month: number;
  upcoming: number;
  balance: number;
  /** #39 — cash collected on «مكتمل» and not yet handed back. */
  owedToApp: number;
  /** Recorded by the administration — an advance, a penalty. */
  owedOther: number;
  debts: { id: string; amount: number; reason: string | null; dueDate: string; fromCash: boolean; state: InvoiceState }[];
  invoices: {
    id: string;
    number: string;
    amount: number;
    reason: string | null;
    dueDate: string;
    paidAt: string | null;
    state: InvoiceState;
  }[];
  currency: string;
  hasWallet: boolean;
};

type Movement = {
  id: string;
  amount: number | string;
  type: string;
  description: string | null;
  createdAt: string;
  order: { orderNumber: string } | null;
};

export default function FinancePage() {
  const { data: earnings, isLoading, error: earningsError } = useDashboardData<Earnings>({
    url: "/api/dashboard/earnings",
    refreshInterval: 60_000,
  });

  // The ledger behind the totals. Same source, so the two can never disagree.
  const { data: movements, isLoading: movementsLoading, error, refetch, isPartial } =
    useServerList<Movement>({ url: "/api/transactions" });

  const owedToApp = earnings?.owedToApp ?? 0;
  const owedOther = earnings?.owedOther ?? 0;
  const owedAll = owedToApp + owedOther;

  const columns: Column<Movement>[] = useMemo(
    () => [
      {
        key: "createdAt",
        header: "التاريخ",
        render: (r) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {formatDateTime(r.createdAt)}
          </span>
        ),
        sortValue: (r) => new Date(r.createdAt).getTime(),
      },
      {
        key: "description",
        header: "البيان",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate text-foreground">{r.description || "حركة مالية"}</p>
            {r.order ? (
              <p className="truncate font-mono text-xs text-muted-foreground" dir="ltr">
                {r.order.orderNumber}
              </p>
            ) : null}
          </div>
        ),
      },
      {
        key: "type",
        header: "النوع",
        render: (r) => (
          <Pill tone={r.type === "CREDIT" ? "positive" : "danger"}>
            {r.type === "CREDIT" ? "إيداع" : "خصم"}
          </Pill>
        ),
      },
      {
        key: "amount",
        header: "المبلغ",
        align: "end",
        render: (r) => (
          <span
            className={`whitespace-nowrap font-semibold tabular-nums ${
              r.type === "CREDIT"
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-red-600 dark:text-red-400"
            }`}
          >
            {r.type === "CREDIT" ? "+" : "−"}
            {formatCurrency(r.amount)}
          </span>
        ),
        sortValue: (r) => Number(r.amount),
      },
    ],
    []
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="المالية"
        subtitle="أرباحك ورصيدك — محسوبة من دفتر محفظتك"
        icon={WalletIcon}
      />

      {/* #39 — «أرباحك الصافية» و«مبالغ مستحقة للتطبيق بذمتك من التحصيل
          النقدي», side by side, as the owner asked. Shown whenever cash is
          owed, even before a wallet exists: a collection whose settlement
          failed has a debt and no wallet yet. «—» on a failed load, never a
          zero the request cannot vouch for. */}
      {earningsError || (earnings && (earnings.hasWallet || owedAll > 0)) ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-4">
            <p className="text-sm font-semibold text-foreground">أرباحك الصافية</p>
            <p className="mt-1 text-2xl font-bold text-emerald-600 dark:text-emerald-400">
              {earningsError ? "—" : formatCurrency(earnings?.balance ?? 0)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">حصتك من الطلبات المسوّاة، في رصيد محفظتك</p>
          </div>
          <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4">
            <p className="text-sm font-semibold text-foreground">مبالغ مستحقة للتطبيق بذمتك</p>
            <p className="mt-1 text-2xl font-bold text-amber-600 dark:text-amber-400">
              {earningsError ? "—" : formatCurrency(earnings?.owedToApp ?? 0)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              من التحصيل النقدي — تُسلَّم للتطبيق أو تُخصم من رصيدك
            </p>
            {owedOther > 0 ? (
              <p className="mt-1 text-xs font-medium text-foreground">
                و{formatCurrency(owedOther)} مبالغ أخرى سجّلتها الإدارة
              </p>
            ) : null}
          </div>
          {!earningsError && earnings && owedAll > 0 ? (
            <p className="text-xs text-muted-foreground sm:col-span-2">
              الصافي بعد التسليم:{" "}
              <span className="font-semibold text-foreground">{formatCurrency(earnings.balance - owedAll)}</span>
              {earnings.balance - owedAll < 0 ? " — بذمتك للتطبيق" : " — لك"}
            </p>
          ) : null}
        </div>
      ) : null}

      {!isLoading && earnings && !earnings.hasWallet ? (
        <p className="rounded-xl border border-dashed border-border bg-card px-4 py-6 text-center text-sm text-muted-foreground">
          لا محفظة مرتبطة بحسابك بعد — تُنشأ عند أول تسوية.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile
            label="الرصيد الحالي"
            value={isLoading ? "…" : formatCurrency(earnings?.balance ?? 0)}
            icon={WalletIcon}
          />
          <StatTile
            label="أرباح اليوم"
            value={isLoading ? "…" : formatCurrency(earnings?.today ?? 0)}
            icon={TrendingUp}
          />
          <StatTile
            label="أرباح الشهر"
            value={isLoading ? "…" : formatCurrency(earnings?.month ?? 0)}
            icon={TrendingUp}
          />
          <StatTile
            label="قيد التسوية"
            // Gross value of delivered-but-unsettled work, not a payout: the
            // partner's share depends on the rule that will apply.
            value={isLoading ? "…" : formatCurrency(earnings?.upcoming ?? 0)}
            hint="قيمة أعمال منجزة لم تُسوَّ بعد"
            icon={Coins}
          />
        </div>
      )}

      {/* What they owe, line by line. A debt or an invoice from the
          administration reached them as a notice only, and held up their payout
          with nothing on this screen to say why. */}
      {earnings && earnings.debts.length > 0 ? (
        <Account title="ما عليك للتطبيق">
          {earnings.debts.map((d) => (
            <Line
              key={d.id}
              title={d.reason ?? "مبلغ مستحق"}
              sub={`${d.fromCash ? "تحصيل نقدي" : "من الإدارة"} · يُسدَّد قبل نهاية ${formatDate(d.dueDate)}`}
              amount={d.amount}
              state={DEBT_STATE_LABELS[d.state]}
            />
          ))}
        </Account>
      ) : null}

      {earnings && earnings.invoices.length > 0 ? (
        <Account title="فواتيرك">
          {earnings.invoices.map((i) => (
            <Line
              key={i.id}
              title={`${i.number} — ${i.reason ?? "فاتورة"}`}
              sub={i.paidAt ? `دُفعت ${formatDate(i.paidAt)}` : `الاستحقاق ${formatDate(i.dueDate)}`}
              amount={i.amount}
              state={INVOICE_STATE_LABELS[i.state]}
              printHref={`/invoices/${i.id}/print`}
            />
          ))}
        </Account>
      ) : null}

      <DataTable
        rows={movements}
        columns={columns}
        isLoading={movementsLoading}
        error={error}
        onRetry={refetch}
        isPartial={isPartial}
        searchable={(r) => `${r.description ?? ""} ${r.order?.orderNumber ?? ""}`}
        searchPlaceholder="بحث في الحركات..."
        filters={[
          {
            key: "type",
            label: "كل الأنواع",
            options: [
              { value: "CREDIT", label: "إيداع" },
              { value: "DEBIT", label: "خصم" },
            ],
            match: (r, v) => r.type === v,
          },
        ]}
        emptyMessage="لا حركات مالية بعد"
      />
    </div>
  );
}

function Account({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-border bg-card">
      <h2 className="border-b border-border px-4 py-3 text-sm font-semibold text-foreground">{title}</h2>
      <ul className="max-h-80 divide-y divide-border overflow-y-auto">{children}</ul>
    </section>
  );
}

function Line({
  title,
  sub,
  amount,
  state,
  printHref,
}: {
  title: string;
  sub: string;
  amount: number;
  state: { label: string; tone: "warning" | "danger" | "positive" | "neutral" };
  printHref?: string;
}) {
  return (
    <li className="flex items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="text-xs text-muted-foreground">{sub}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <div className="text-end">
          <p className="text-sm font-semibold tabular-nums">{formatCurrency(amount)}</p>
          <Pill tone={state.tone}>{state.label}</Pill>
        </div>
        {printHref ? (
          <a
            href={printHref}
            target="_blank"
            rel="noreferrer"
            aria-label={`طباعة ${title}`}
            className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Printer size={15} aria-hidden="true" />
          </a>
        ) : null}
      </div>
    </li>
  );
}
