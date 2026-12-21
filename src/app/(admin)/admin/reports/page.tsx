"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  BarChart3,
  Building2,
  ClipboardList,
  Crown,
  Download,
  FlaskConical,
  HeartPulse,
  Percent,
  Pill as PillIcon,
  Printer,
  Scale,
  Star,
  Stethoscope,
  Wallet,
} from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { PageHeader, StatTile } from "@/components/data/crud-kit";
import { fieldClass } from "@/components/data/form-dialog";
import { TrendChart } from "@/components/charts/chart-primitives";
import { dayInputFromNow, windowEndIso, windowStartIso } from "@/lib/date-window";
import { SERVICE_TYPE_LABELS, labelOf } from "@/lib/labels";
import { formatCurrency, formatDate, formatNumber } from "@/lib/format";
import { toCsv, type CsvSection } from "./csv";

// ─────────────────────────────────────────────────────────────
// Section 9: التقارير (req L255-264) — all nine, over one period the owner picks.
// ─────────────────────────────────────────────────────────────

type Ranked = { id: string; name: string; rating: number; completedOrders: number };
type Tally = { total: number; completed: number; cancelled: number; open: number };
type Rating = { average: number | null; count: number };

type Report = {
  revenue: number;
  profit: number;
  packages: { sold: number; revenue: number };
  orders: Tally;
  satisfaction: Rating;
  topDoctors: Ranked[];
  topLabs: Ranked[];
  topPharmacies: Ranked[];
  topComplexes: Ranked[];
  sanad: { orders: Tally; revenue: number; sessions: number; satisfaction: Rating };
  revenueByService: { key: string; revenue: number; orders: number }[];
  revenueByDay: { date: string; revenue: number; settlements: number }[];
  settlements: {
    settledCount: number;
    settledAmount: number;
    reversedCount: number;
    reversedAmount: number;
    pendingCount: number;
    pendingAmount: number;
  };
};

/** Baghdad days, whole ones. An empty side is open. */
const PRESETS: { label: string; range: () => { from: string; to: string } }[] = [
  { label: "اليوم", range: () => ({ from: dayInputFromNow(), to: dayInputFromNow() }) },
  { label: "هذا الشهر", range: () => ({ from: `${dayInputFromNow().slice(0, 7)}-01`, to: dayInputFromNow() }) },
  { label: "آخر 30 يوماً", range: () => ({ from: dayInputFromNow(-29), to: dayInputFromNow() }) },
  { label: "كل الفترة", range: () => ({ from: "", to: "" }) },
];

const ratingText = (r: Rating) =>
  r.average === null ? "—" : `${formatNumber(r.average)} / 5`;
const rate = (t: Tally) => (t.total ? Math.round((t.completed / t.total) * 1000) / 10 : null);

export default function ReportsPage() {
  const [range, setRange] = useState(() => PRESETS[1].range());
  const inverted = Boolean(range.from && range.to && range.from > range.to);

  const { data, isLoading, error, refetch } = useDashboardData<Report>({
    url: "/api/reports",
    params: {
      from: range.from ? windowStartIso(range.from) : undefined,
      to: range.to ? windowEndIso(range.to) : undefined,
    },
    enabled: !inverted,
  });

  const periodText =
    range.from || range.to
      ? `${range.from ? `من ${formatDate(windowStartIso(range.from))}` : "منذ البداية"}${
          range.to ? ` إلى ${formatDate(windowStartIso(range.to))}` : " حتى الآن"
        }`
      : "كل الفترة";

  const lists = useMemo(
    () =>
      data
        ? [
            { title: "أفضل الأطباء", icon: Stethoscope, rows: data.topDoctors, href: (id: string) => `/admin/partners/${id}` },
            { title: "أفضل المختبرات", icon: FlaskConical, rows: data.topLabs, href: (id: string) => `/admin/partners/${id}` },
            { title: "أفضل الصيدليات", icon: PillIcon, rows: data.topPharmacies, href: (id: string) => `/admin/partners/${id}` },
            { title: "أفضل المجمعات", icon: Building2, rows: data.topComplexes, href: () => "/admin/complexes" },
          ]
        : [],
    [data]
  );

  const exportCsv = () => {
    if (!data) return;
    const s = data.sanad;
    const sections: CsvSection[] = [
      {
        title: `تقرير وريد — ${periodText}`,
        head: ["البند", "القيمة"],
        rows: [
          ["الإيرادات (د.ع)", data.revenue],
          ["صافي أرباح وريد (د.ع)", data.profit],
          ["مبيعات الباقات (د.ع)", data.packages.revenue],
          ["باقات مباعة", data.packages.sold],
          ["الطلبات", data.orders.total],
          ["الطلبات المكتملة", data.orders.completed],
          ["الطلبات الملغاة", data.orders.cancelled],
          ["الطلبات المفتوحة", data.orders.open],
          ["رضا العملاء (من 5)", data.satisfaction.average ?? "—"],
          ["عدد التقييمات", data.satisfaction.count],
          ["تسويات", data.settlements.settledCount],
          ["تسويات معكوسة (د.ع)", data.settlements.reversedAmount],
          ["بانتظار التسوية الآن (د.ع)", data.settlements.pendingAmount],
        ],
      },
      {
        title: "أداء سند",
        head: ["البند", "القيمة"],
        rows: [
          ["الطلبات", s.orders.total],
          ["المكتملة", s.orders.completed],
          ["الملغاة", s.orders.cancelled],
          ["الإيراد (د.ع)", s.revenue],
          ["جلسات سند", s.sessions],
          ["التقييم (من 5)", s.satisfaction.average ?? "—"],
        ],
      },
      {
        title: "الإيرادات حسب الخدمة",
        head: ["الخدمة", "طلبات مُسوّاة", "الإيراد (د.ع)"],
        rows: data.revenueByService.map((r) => [labelOf(SERVICE_TYPE_LABELS, r.key), r.orders, r.revenue]),
      },
      {
        title: "الإيرادات حسب اليوم",
        head: ["اليوم", "تسويات", "الإيراد (د.ع)"],
        rows: data.revenueByDay.map((r) => [r.date, r.settlements, r.revenue]),
      },
      ...lists.map((l) => ({
        title: l.title,
        head: ["الاسم", "طلبات مكتملة", "التقييم"],
        rows: l.rows.map((r) => [r.name, r.completedOrders, r.rating || "—"]),
      })),
    ];
    const url = URL.createObjectURL(new Blob([toCsv(sections)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `warid-report-${range.from || "all"}-${range.to || dayInputFromNow()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <PageHeader title="التقارير" subtitle={periodText} icon={BarChart3} />

      <section className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-3 print:hidden xl:flex-row xl:items-end">
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => {
            const r = p.range();
            const active = r.from === range.from && r.to === range.to;
            return (
              <button
                key={p.label}
                type="button"
                aria-pressed={active}
                onClick={() => setRange(r)}
                className={`h-11 rounded-xl border px-3.5 text-sm font-medium transition-colors ${
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        <div className="grid flex-1 grid-cols-2 gap-2">
          <label className="text-xs text-muted-foreground">
            من تاريخ
            <input
              type="date"
              dir="ltr"
              className={`${fieldClass} mt-1`}
              value={range.from}
              max={range.to || undefined}
              onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))}
            />
          </label>
          <label className="text-xs text-muted-foreground">
            إلى تاريخ
            <input
              type="date"
              dir="ltr"
              className={`${fieldClass} mt-1`}
              value={range.to}
              min={range.from || undefined}
              onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))}
            />
          </label>
        </div>
        <div className="flex gap-2">
          <ToolButton onClick={exportCsv} disabled={!data || inverted} icon={Download}>
            تصدير CSV
          </ToolButton>
          <ToolButton onClick={() => window.print()} disabled={!data || inverted} icon={Printer}>
            طباعة
          </ToolButton>
        </div>
      </section>

      {inverted ? (
        <p className="rounded-2xl border border-border bg-card p-8 text-center text-sm text-destructive">
          تاريخ البداية يجب أن يسبق تاريخ النهاية
        </p>
      ) : error ? (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-card p-10 text-center">
          <p className="text-sm text-destructive">تعذّر تحميل التقرير</p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="rounded-xl border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-accent"
          >
            إعادة المحاولة
          </button>
        </div>
      ) : isLoading || !data ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-2xl border border-border bg-card" />
          ))}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <StatTile label="الإيرادات" value={formatCurrency(data.revenue)} hint="الطلبات المُسوّاة في الفترة" icon={Wallet} />
            <StatTile label="صافي أرباح وريد" value={formatCurrency(data.profit)} hint="حصة وريد منها" icon={Percent} />
            <StatTile
              label="مبيعات الباقات"
              value={formatCurrency(data.packages.revenue)}
              hint={`${formatNumber(data.packages.sold)} باقة — خارج الإيرادات`}
              icon={Crown}
            />
            <StatTile
              label="الطلبات"
              value={formatNumber(data.orders.total)}
              hint={`${formatNumber(data.orders.completed)} مكتمل · ${formatNumber(data.orders.cancelled)} ملغي · ${formatNumber(data.orders.open)} مفتوح`}
              icon={ClipboardList}
            />
            <StatTile
              label="رضا العملاء"
              value={ratingText(data.satisfaction)}
              hint={`${formatNumber(data.satisfaction.count)} تقييم`}
              icon={Star}
            />
          </div>

          {data.revenueByDay.length > 1 ? (
            <Card title="الإيرادات حسب يوم التسوية">
              <TrendChart
                data={data.revenueByDay.map((d) => ({
                  label: `${Number(d.date.slice(8, 10))}/${Number(d.date.slice(5, 7))}`,
                  value: d.revenue,
                }))}
              />
            </Card>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="أداء سند" icon={HeartPulse}>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <Figure label="الطلبات" value={formatNumber(data.sanad.orders.total)} hint={shareOf(data.sanad.orders.total, data.orders.total)} />
                <Figure
                  label="نسبة الإنجاز"
                  value={rate(data.sanad.orders) === null ? "—" : `${formatNumber(rate(data.sanad.orders))}%`}
                  hint={`${formatNumber(data.sanad.orders.completed)} مكتمل`}
                />
                <Figure label="الإيراد" value={formatCurrency(data.sanad.revenue)} hint={shareOf(data.sanad.revenue, data.revenue)} />
                <Figure label="جلسات سند" value={formatNumber(data.sanad.sessions)} />
                <Figure
                  label="رضا مرضى سند"
                  value={ratingText(data.sanad.satisfaction)}
                  hint={`${formatNumber(data.sanad.satisfaction.count)} تقييم`}
                />
              </dl>
            </Card>

            <Card title="الإيرادات حسب الخدمة" icon={BarChart3}>
              {data.revenueByService.length ? (
                <ul className="divide-y divide-border">
                  {data.revenueByService.map((r) => (
                    <li key={r.key} className="flex items-center justify-between gap-3 py-2 text-sm">
                      <span className="text-foreground">{labelOf(SERVICE_TYPE_LABELS, r.key)}</span>
                      <span className="text-end">
                        <span className="font-semibold tabular-nums text-foreground">{formatCurrency(r.revenue)}</span>
                        <span className="ms-2 text-xs text-muted-foreground">{formatNumber(r.orders)} طلب</span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <None />
              )}
            </Card>
          </div>

          <div>
            <p className="mb-2 text-xs text-muted-foreground">
              الترتيب بين الشركاء النشطين: الأكثر طلبات مكتملة ممّا ورد في الفترة، ثم الأعلى تقييماً.
            </p>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {lists.map((list) => (
                <Card key={list.title} title={list.title} icon={list.icon}>
                  {list.rows.length ? (
                    <ol className="divide-y divide-border">
                      {list.rows.map((r, i) => (
                        <li key={r.id}>
                          <Link
                            href={list.href(r.id)}
                            className="flex items-center gap-3 rounded-lg py-2 transition-colors hover:bg-muted/40"
                          >
                            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-bold text-muted-foreground">
                              {formatNumber(i + 1)}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-sm text-foreground">{r.name}</span>
                            <span className="shrink-0 text-xs text-muted-foreground">
                              {formatNumber(r.completedOrders)} طلب مكتمل
                            </span>
                            <span className="flex w-12 shrink-0 items-center justify-end gap-1 text-xs font-semibold text-amber-600 dark:text-amber-400">
                              {r.rating ? (
                                <>
                                  {formatNumber(r.rating)} <Star size={11} className="fill-current" aria-hidden="true" />
                                </>
                              ) : (
                                <span className="font-normal text-muted-foreground">بلا تقييم</span>
                              )}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="py-4 text-center text-sm text-muted-foreground">لا طلبات مكتملة في هذه الفترة</p>
                  )}
                </Card>
              ))}
            </div>
          </div>

          <Card title="التسويات" icon={Scale} href="/admin/settlements" linkLabel="إدارة التسويات">
            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Figure
                label="وُزّع في الفترة"
                value={formatCurrency(data.settlements.settledAmount)}
                hint={`${formatNumber(data.settlements.settledCount)} تسوية`}
              />
              <Figure
                label="عُكس في الفترة"
                value={formatCurrency(data.settlements.reversedAmount)}
                hint={`${formatNumber(data.settlements.reversedCount)} تسوية معكوسة`}
              />
              {/* A backlog has no period — whatever the dates say, it waits now. */}
              <Figure
                label="بانتظار التسوية الآن"
                value={formatCurrency(data.settlements.pendingAmount)}
                hint={`${formatNumber(data.settlements.pendingCount)} طلب منجز لم يُوزّع`}
              />
            </dl>
          </Card>
        </>
      )}
    </div>
  );
}

/* ------------------------------- pieces --------------------------------- */

const shareOf = (part: number, whole: number) =>
  whole ? `${formatNumber(Math.round((part / whole) * 100))}% من الكل` : undefined;

function ToolButton({
  children,
  onClick,
  disabled,
  icon: Icon,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  icon: typeof Download;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex h-11 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-border px-4 text-sm font-semibold text-foreground transition-colors hover:bg-accent disabled:opacity-50"
    >
      <Icon size={15} aria-hidden="true" />
      {children}
    </button>
  );
}

function Card({
  title,
  icon: Icon,
  children,
  href,
  linkLabel,
}: {
  title: string;
  icon?: typeof Download;
  children: React.ReactNode;
  href?: string;
  linkLabel?: string;
}) {
  return (
    <section className="break-inside-avoid rounded-2xl border border-border bg-card p-4 sm:p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          {Icon ? <Icon size={16} aria-hidden="true" /> : null} {title}
        </h2>
        {href ? (
          <Link href={href} className="text-xs font-semibold text-primary hover:underline print:hidden">
            {linkLabel} ←
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function Figure({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-lg font-bold tabular-nums text-foreground">{value}</dd>
      {hint ? <dd className="mt-0.5 text-xs text-muted-foreground">{hint}</dd> : null}
    </div>
  );
}

const None = () => <p className="py-4 text-center text-sm text-muted-foreground">لا إيراد في هذه الفترة</p>;
