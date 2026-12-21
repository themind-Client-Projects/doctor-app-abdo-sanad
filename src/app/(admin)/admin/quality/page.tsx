"use client";

import { useState } from "react";
import { Activity, MessageSquare, Star } from "lucide-react";
import { useAllRows } from "@/hooks/use-all-rows";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useServerFilters } from "@/hooks/use-server-filters";
import { DataTable, type Column } from "@/components/data/data-table";
import { FormDialog, fieldClass } from "@/components/data/form-dialog";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { PageHeader, Pill, StatTile } from "@/components/data/crud-kit";
import { SERVICE_TYPE_LABELS, labelOf, optionsOf } from "@/lib/labels";
import { windowEndIso, windowStartIso } from "@/lib/date-window";
import { formatDateTime, formatNumber, formatPercent } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// مؤشرات الجودة (req L262)
//
// Patient feedback is the quality signal the system actually records. Every
// figure above the table is computed by the server over the filtered set.
// ─────────────────────────────────────────────────────────────

type Feedback = {
  id: string;
  rating: number;
  comment: string | null;
  createdAt: string;
  patient: { id: string; name: string | null } | null;
  order: { id: string; orderNumber: string; serviceType: string; providers: string[] } | null;
};

type Summary = { total: number; average: number; counts: Record<"1" | "2" | "3" | "4" | "5", number> };

const EMPTY_FILTERS = { q: "", rating: "", serviceType: "", from: "", to: "" };

const STAR_LABELS: Record<number, string> = { 5: "5 نجوم", 4: "4 نجوم", 3: "3 نجوم", 2: "نجمتان", 1: "نجمة واحدة" };

export default function QualityPage() {
  const filters = useServerFilters(EMPTY_FILTERS);
  const [reading, setReading] = useState<Feedback | null>(null);
  const { from, to, rating, ...rest } = filters.params;
  const query = {
    url: "/api/feedback",
    params: {
      ...rest,
      minRating: rating,
      maxRating: rating,
      from: from ? windowStartIso(from) : undefined,
      to: to ? windowEndIso(to) : undefined,
    },
  };
  const { data, isLoading, error, refetch, complete } = useAllRows<Feedback>(query);
  // The same request as the first page above — one cache key, one round trip.
  const { meta } = useDashboardData<Feedback[]>({ url: query.url, params: { ...query.params, limit: "100" } });
  const summary = meta?.summary as Summary | undefined;

  const total = summary?.total ?? 0;
  const share = (n: number) => (total ? Math.round((n / total) * 1000) / 10 : null);
  const counts = summary?.counts;
  // Standard CSAT: 4- and 5-star as a share of all responses.
  const satisfied = counts ? share(counts["4"] + counts["5"]) : null;
  const detractors = counts ? share(counts["1"] + counts["2"]) : null;

  const columns: Column<Feedback>[] = [
    { key: "rating", header: "التقييم", render: (r) => <Stars value={r.rating} />, sortValue: (r) => r.rating },
    {
      key: "patient",
      header: "المريض",
      render: (r) => <span className="font-medium text-foreground">{r.patient?.name ?? "—"}</span>,
      sortValue: (r) => r.patient?.name ?? "",
    },
    {
      key: "service",
      header: "الخدمة",
      render: (r) =>
        r.order ? (
          <div className="min-w-0">
            <Pill>{labelOf(SERVICE_TYPE_LABELS, r.order.serviceType)}</Pill>
            <p className="mt-1 text-xs text-muted-foreground">{r.order.providers.join("، ") || "بلا مزوّد مسجّل"}</p>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        ),
      sortValue: (r) => r.order?.providers[0] ?? "",
    },
    {
      key: "comment",
      header: "الملاحظة",
      render: (r) =>
        r.comment ? (
          <span className="line-clamp-2 max-w-md text-xs leading-relaxed text-muted-foreground">{r.comment}</span>
        ) : (
          <span className="text-xs text-muted-foreground">بدون تعليق</span>
        ),
    },
    {
      key: "createdAt",
      header: "التاريخ",
      secondary: true,
      render: (r) => (
        <span className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(r.createdAt)}</span>
      ),
      sortValue: (r) => new Date(r.createdAt).getTime(),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader title="مؤشرات الجودة" subtitle="تقييمات المرضى وملاحظاتهم بعد كل طلب" icon={Activity} />

      <ServerFilterBar
        idPrefix="quality"
        search={{ placeholder: "بحث بالمريض أو نص الملاحظة أو رقم الطلب..." }}
        selects={[
          {
            key: "rating",
            label: "التقييم",
            placeholder: "كل التقييمات",
            options: [5, 4, 3, 2, 1].map((n) => ({ value: String(n), label: STAR_LABELS[n] })),
          },
          { key: "serviceType", label: "الخدمة", placeholder: "كل الخدمات", options: optionsOf(SERVICE_TYPE_LABELS) },
        ]}
        values={filters.values}
        onChange={(key, value) => filters.set(key as keyof typeof EMPTY_FILTERS, value)}
        isActive={filters.isActive}
        onReset={filters.reset}
      />
      <div className="flex flex-wrap gap-3">
        {(["from", "to"] as const).map((key) => (
          <label key={key} className="flex items-center gap-2 whitespace-nowrap text-xs text-muted-foreground">
            {key === "from" ? "من تاريخ" : "إلى تاريخ"}
            <input
              type="date"
              dir="ltr"
              className={`${fieldClass} w-auto`}
              value={filters.values[key]}
              onChange={(e) => filters.set(key, e.target.value)}
            />
          </label>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatTile
          label="متوسط التقييم"
          value={total ? `${formatNumber(summary!.average)} / 5` : "—"}
          hint={`${formatNumber(total)} تقييم`}
          icon={Star}
        />
        <StatTile label="نسبة الرضا" value={formatPercent(satisfied)} hint="4 أو 5 نجوم" icon={Activity} />
        <StatTile label="نسبة عدم الرضا" value={formatPercent(detractors)} hint="نجمة أو نجمتان" icon={MessageSquare} />
      </div>

      <section className="rounded-2xl border border-border bg-card p-4">
        <h2 className="mb-3 text-sm font-semibold text-foreground">توزيع التقييمات</h2>
        <div className="space-y-2">
          {([5, 4, 3, 2, 1] as const).map((star) => {
            const count = counts?.[`${star}`] ?? 0;
            const percent = share(count) ?? 0;
            return (
              <div key={star} className="flex items-center gap-3">
                <span className="w-20 shrink-0 text-xs text-muted-foreground">{STAR_LABELS[star]}</span>
                <div
                  className="h-2 flex-1 overflow-hidden rounded-full bg-muted"
                  role="img"
                  aria-label={`${STAR_LABELS[star]}: ${percent}%`}
                >
                  <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${percent}%` }} />
                </div>
                <span className="w-12 shrink-0 text-end text-xs tabular-nums text-muted-foreground">{formatNumber(count)}</span>
              </div>
            );
          })}
        </div>
      </section>

      <DataTable
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        isPartial={!complete}
        emptyMessage={filters.isActive ? "لا تقييمات تطابق البحث" : "لا توجد تقييمات بعد"}
        actions={(r) => (
          <button
            type="button"
            onClick={() => setReading(r)}
            className="whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            عرض
          </button>
        )}
      />

      <FormDialog
        open={reading !== null}
        readOnly
        title="تقييم مريض"
        description={reading ? `${reading.patient?.name ?? "—"} · ${formatDateTime(reading.createdAt)}` : undefined}
        onClose={() => setReading(null)}
        onSubmit={() => {}}
      >
        {reading ? (
          <div className="space-y-3 text-sm">
            <Stars value={reading.rating} />
            <p className="whitespace-pre-wrap leading-relaxed text-foreground">{reading.comment ?? "بدون تعليق"}</p>
            {reading.order ? (
              <p className="text-xs text-muted-foreground">
                {labelOf(SERVICE_TYPE_LABELS, reading.order.serviceType)} · طلب{" "}
                <span dir="ltr">#{reading.order.orderNumber}</span>
                {reading.order.providers.length ? ` · ${reading.order.providers.join("، ")}` : ""}
              </p>
            ) : null}
          </div>
        ) : null}
      </FormDialog>
    </div>
  );
}

function Stars({ value }: { value: number }) {
  return (
    <span className="inline-flex items-center gap-0.5" role="img" aria-label={`${value} من 5 نجوم`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          size={13}
          aria-hidden="true"
          className={n <= value ? "fill-amber-400 text-amber-400" : "text-muted-foreground/30"}
        />
      ))}
    </span>
  );
}
