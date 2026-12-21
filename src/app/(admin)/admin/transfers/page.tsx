"use client";

import { useMemo } from "react";
import { ArrowLeftRight, Download, Printer, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import { useAllRows } from "@/hooks/use-all-rows";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useServerList } from "@/hooks/use-server-list";
import { DataTable, type Column } from "@/components/data/data-table";
import { DateRangeField } from "@/components/data/date-range-field";
import { PageHeader, Pill, StatTile } from "@/components/data/crud-kit";
import { SearchableSelect } from "@/components/data/searchable-select";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { windowEndIso, windowStartIso } from "@/lib/date-window";
import { TRANSACTION_KIND_LABELS, type TransactionKind } from "@/lib/ledger";
import {
  PARTNER_TYPE_LABELS,
  SERVICE_TYPE_LABELS,
  TRANSACTION_TYPE_LABELS,
  labelOf,
  optionsOf,
} from "@/lib/labels";
import { formatCurrency, formatDateTime, formatNumber } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// سجل التحويلات (req L243)
//
// Read-only, and that is the design: a movement is written together with the
// balance it moves — by a settlement, by «تحويل» on المحافظ, or by a debt taken
// from a balance. A hand-authored row here would put the two out of agreement.
//
// The tiles are the server's totals over everything the filters match. They
// summed the newest hundred rows and called it «إجمالي».
// ─────────────────────────────────────────────────────────────

type Transaction = {
  id: string;
  amount: number;
  type: string;
  kind: TransactionKind | null;
  description: string | null;
  createdAt: string;
  wallet: {
    id: string;
    partnerId: string;
    partner: { id: string; name: string; type: string } | null;
  } | null;
  order: { id: string; orderNumber: string; serviceType: string } | null;
};

type Summary = { credit: number; debit: number; net: number; count: number };

const EMPTY_FILTERS = { q: "", partnerId: "", type: "", kind: "", from: "", to: "" };

const kindLabel = (t: Transaction) =>
  t.kind ? TRANSACTION_KIND_LABELS[t.kind] : labelOf(TRANSACTION_TYPE_LABELS, t.type);

/** Opened in Excel: a BOM so Arabic is read as UTF-8, and a leading quote on
 *  anything Excel would run as a formula. */
function downloadCsv(rows: Transaction[]) {
  const cell = (value: string | number) => {
    const text = String(value);
    return `"${(typeof value === "string" && /^[=+\-@]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
  };
  const lines = [
    ["التاريخ", "الشريك", "النوع", "الحركة", "المبلغ", "الطلب", "البيان"],
    ...rows.map((r) => [
      formatDateTime(r.createdAt),
      r.wallet?.partner?.name ?? "",
      labelOf(TRANSACTION_TYPE_LABELS, r.type),
      kindLabel(r),
      r.type === "CREDIT" ? Number(r.amount) : -Number(r.amount),
      r.order?.orderNumber ?? "",
      r.description ?? "",
    ]),
  ].map((line) => line.map(cell).join(","));
  const url = URL.createObjectURL(new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "سجل-التحويلات.csv";
  link.click();
  URL.revokeObjectURL(url);
}

const buttonClass =
  "inline-flex h-10 items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50";

export default function TransfersPage() {
  const filters = useServerFilters(EMPTY_FILTERS);
  const { from, to, ...rest } = filters.params;
  const { data, summary, isPartial, complete, isLoading, error, refetch } = useServerList<Transaction, Summary>({
    url: "/api/transactions",
    params: {
      ...rest,
      // Whole Baghdad days, the last one included.
      from: from ? windowStartIso(from) : undefined,
      to: to ? windowEndIso(to) : undefined,
    },
  });
  const { data: partners } = useAllRows<{ id: string; name: string; type: string }>({ url: "/api/partners" });

  const columns: Column<Transaction>[] = useMemo(
    () => [
      {
        key: "createdAt",
        header: "التاريخ",
        render: (r) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(r.createdAt)}</span>
        ),
        sortValue: (r) => new Date(r.createdAt).getTime(),
      },
      {
        key: "partner",
        header: "الشريك",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{r.wallet?.partner?.name ?? "—"}</p>
            <p className="truncate text-xs text-muted-foreground">
              {labelOf(PARTNER_TYPE_LABELS, r.wallet?.partner?.type)}
            </p>
          </div>
        ),
        sortValue: (r) => r.wallet?.partner?.name ?? "",
      },
      {
        key: "type",
        header: "النوع",
        render: (r) => (
          <div className="space-y-1">
            <Pill tone={r.type === "CREDIT" ? "positive" : "danger"}>{labelOf(TRANSACTION_TYPE_LABELS, r.type)}</Pill>
            {r.kind ? <p className="text-xs text-muted-foreground">{TRANSACTION_KIND_LABELS[r.kind]}</p> : null}
          </div>
        ),
      },
      {
        key: "amount",
        header: "المبلغ",
        align: "end",
        render: (r) => (
          <span
            className={`whitespace-nowrap font-semibold tabular-nums ${
              r.type === "CREDIT" ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"
            }`}
          >
            {r.type === "CREDIT" ? "+" : "−"}
            {formatCurrency(r.amount)}
          </span>
        ),
        sortValue: (r) => Number(r.amount),
      },
      {
        key: "order",
        header: "الطلب",
        secondary: true,
        render: (r) =>
          r.order ? (
            <div className="min-w-0">
              <p className="whitespace-nowrap text-xs tabular-nums text-foreground">
                <bdi>{r.order.orderNumber}</bdi>
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {labelOf(SERVICE_TYPE_LABELS, r.order.serviceType)}
              </p>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      {
        key: "description",
        header: "البيان",
        secondary: true,
        render: (r) => <span className="text-xs text-muted-foreground">{r.description || "—"}</span>,
      },
    ],
    []
  );

  const partnerId = filters.values.partnerId;
  const statement = new URLSearchParams();
  if (filters.values.from) statement.set("from", filters.values.from);
  if (filters.values.to) statement.set("to", filters.values.to);

  return (
    <div className="space-y-5">
      <PageHeader
        title="سجل التحويلات"
        subtitle="كل حركة على محافظ الشركاء — تسويات الطلبات، والتحويلات اليدوية، وتسديد الديون من الرصيد"
        icon={ArrowLeftRight}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          label="إجمالي الإيداعات"
          value={summary ? formatCurrency(summary.credit) : "—"}
          icon={TrendingUp}
        />
        <StatTile label="إجمالي السحوبات" value={summary ? formatCurrency(summary.debit) : "—"} icon={TrendingDown} />
        <StatTile label="الصافي" value={summary ? formatCurrency(summary.net) : "—"} icon={Wallet} />
        <StatTile
          label="عدد الحركات"
          value={summary ? formatNumber(summary.count) : "—"}
          hint={filters.isActive ? "حسب التصفية" : "منذ البداية"}
          icon={ArrowLeftRight}
        />
      </div>

      <ServerFilterBar
        idPrefix="tr"
        search={{ placeholder: "بحث بالشريك أو رقم الطلب أو البيان..." }}
        selects={[
          {
            key: "type",
            label: "النوع",
            placeholder: "إيداع وسحب",
            options: optionsOf(TRANSACTION_TYPE_LABELS),
          },
          {
            key: "kind",
            label: "الحركة",
            placeholder: "كل الحركات",
            options: optionsOf(TRANSACTION_KIND_LABELS),
          },
        ]}
        values={filters.values}
        onChange={(key, value) => filters.set(key as keyof typeof EMPTY_FILTERS, value)}
        isActive={filters.isActive}
        onReset={filters.reset}
      />

      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="w-full sm:w-64">
            <SearchableSelect
              value={partnerId}
              options={(partners ?? []).map((p) => ({
                value: p.id,
                label: p.name,
                hint: labelOf(PARTNER_TYPE_LABELS, p.type),
              }))}
              onChange={(v) => filters.set("partnerId", v)}
              placeholder="كل الشركاء"
              searchPlaceholder="ابحث عن شريك..."
            />
          </div>
          <DateRangeField
            idPrefix="tr"
            from={filters.values.from}
            to={filters.values.to}
            onChange={(key, value) => filters.set(key, value)}
          />
        </div>
        <div className="flex gap-2">
          {partnerId ? (
            <a
              href={`/statements/${partnerId}${statement.size ? `?${statement}` : ""}`}
              target="_blank"
              rel="noreferrer"
              className={buttonClass}
            >
              <Printer size={15} aria-hidden="true" />
              كشف حساب
            </a>
          ) : null}
          <button
            type="button"
            className={buttonClass}
            // Not before every row is in: half a ledger looks like a whole one.
            disabled={!data?.length || !complete}
            onClick={() => downloadCsv(data ?? [])}
          >
            <Download size={15} aria-hidden="true" />
            تنزيل CSV
          </button>
        </div>
      </div>

      <DataTable
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        isPartial={isPartial}
        emptyMessage={filters.isActive ? "لا حركات تطابق التصفية" : "لا توجد حركات مالية بعد"}
      />
    </div>
  );
}
