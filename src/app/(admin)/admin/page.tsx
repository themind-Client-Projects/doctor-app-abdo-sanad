"use client";

import Link from "next/link";
import {
  Activity,
  AlertCircle,
  CalendarClock,
  ClipboardList,
  Crown,
  Hourglass,
  Percent,
  Star,
  TrendingDown,
  TrendingUp,
  UserRound,
  Users,
  Wallet,
} from "lucide-react";
import { SetupGapsPanel } from "@/components/admin/setup-gaps-panel";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import type { SetupGap } from "@/server/services/setup-gaps";
import { DonutChart, DonutLegend, TrendChart } from "@/components/charts/chart-primitives";
import { formatCurrency, formatNumber, formatRelative } from "@/lib/format";
import {
  CHANNEL_LABELS,
  ORDER_STATUS_LABELS,
  PARTNER_STATUS_LABELS,
  PARTNER_TYPE_LABELS,
  SERVICE_TYPE_LABELS,
  labelOf,
} from "@/lib/labels";

// ─────────────────────────────────────────────────────────────
// Command Center — لوحة المدير العام (req L117-127)
//
// The eight figures the requirement lists come first, each one a link to the
// screen that acts on it. «إيراد» on this page always means settled orders —
// see src/server/services/platform-figures.ts.
// ─────────────────────────────────────────────────────────────

type Metric = { value: number | null; change?: number | null; count?: number };

type Overview = {
  kpis: Record<
    | "ordersToday"
    | "activeOrders"
    | "heldOrders"
    | "totalOrders"
    | "totalRevenue"
    | "platformProfit"
    | "packages"
    | "patients"
    | "activeUsersToday"
    | "totalUsers"
    | "satisfaction",
    Metric
  >;
  ordersByStatus: { status: string; count: number }[];
  partnersByStatus: { status: string; count: number; percent: number }[];
  revenueByService: { key: string; revenue: number }[];
  revenueTrend: { date: string; revenue: number }[];
  byChannel: { channel: string; orders: number; revenue: number; partners: number }[];
  services: { serviceType: string; live: number; total: number }[];
  patientWallets: { count: number; totalBalance: number };
  featureFlags: { key: string; label: string; isEnabled: boolean }[];
  topPartners: { partnerId: string; name: string | null; type: string | null; revenue: number }[];
  recentActivity: { id: string; action: string; subject: string | null; at: string; user: string | null }[];
  completion: { total: number; completed: number; rate: number | null };
  setupGaps: SetupGap[];
};

/** The chart palette has seven colours. The four on-the-way statuses are one
 *  slice, so no two slices share a colour and each still means one thing. */
const STATUS_GROUPS: { label: string; statuses: string[] }[] = [
  { label: ORDER_STATUS_LABELS.COMPLETED, statuses: ["COMPLETED"] },
  { label: ORDER_STATUS_LABELS.NEW, statuses: ["NEW"] },
  { label: ORDER_STATUS_LABELS.ACCEPTED, statuses: ["ACCEPTED"] },
  { label: ORDER_STATUS_LABELS.ASSIGNED, statuses: ["ASSIGNED"] },
  { label: "قيد التنفيذ والطريق", statuses: ["IN_TRANSIT", "ARRIVED", "IN_PROGRESS"] },
  { label: ORDER_STATUS_LABELS.DELAYED, statuses: ["DELAYED"] },
  { label: ORDER_STATUS_LABELS.CANCELLED, statuses: ["CANCELLED"] },
];

export default function AdminCommandCenter() {
  const { data, isLoading, error, refetch } = useDashboardData<Overview>({
    url: "/api/dashboard/admin-overview",
    refreshInterval: 60_000,
  });

  // Only when there is nothing to show: one failed refresh used to replace the
  // whole page with this line.
  if (error && !data) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm text-destructive">
        <p className="flex items-center gap-2">
          <AlertCircle size={16} className="shrink-0" aria-hidden="true" />
          تعذّر تحميل بيانات اللوحة
        </p>
        <button
          type="button"
          onClick={() => void refetch()}
          className="rounded-lg border border-destructive/30 px-3 py-1.5 text-xs font-semibold hover:bg-destructive/10"
        >
          إعادة المحاولة
        </button>
      </div>
    );
  }

  const k = data?.kpis;
  const orderSlices = STATUS_GROUPS.map((g) => ({
    label: g.label,
    value: (data?.ordersByStatus ?? [])
      .filter((s) => g.statuses.includes(s.status))
      .reduce((a, s) => a + s.count, 0),
  })).filter((s) => s.value > 0);
  const serviceSlices = (data?.revenueByService ?? []).map((s) => ({
    label: labelOf(SERVICE_TYPE_LABELS, s.key),
    value: s.revenue,
  }));
  const settledRevenue = (data?.byChannel ?? []).reduce((a, x) => a + x.revenue, 0);

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-foreground">لوحة المدير العام</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">نظرة شاملة على أداء المنصة</p>
        </div>
        {error ? <p className="text-xs text-destructive">تعذّر التحديث — الأرقام من آخر تحميل ناجح</p> : null}
      </header>

      <SetupGapsPanel gaps={data?.setupGaps ?? []} />

      <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <KpiCard
          label="طلبات اليوم"
          value={formatNumber(k?.ordersToday.value)}
          change={k?.ordersToday.change}
          icon={<CalendarClock size={18} />}
          tone="blue"
          loading={isLoading}
          href="/operations/orders"
        />
        <KpiCard
          label="الطلبات النشطة"
          hint="جديدة أو قيد التنفيذ"
          value={formatNumber(k?.activeOrders.value)}
          icon={<ClipboardList size={18} />}
          tone="indigo"
          loading={isLoading}
          href="/operations/orders"
        />
        <KpiCard
          label="معلّقة/متأخرة"
          hint="طلبات وُضعت قيد التعليق"
          value={formatNumber(k?.heldOrders.value)}
          icon={<Hourglass size={18} />}
          tone="rose"
          loading={isLoading}
          href="/operations/orders"
        />
        <KpiCard
          label="إجمالي الإيرادات"
          hint="الطلبات المُسوّاة"
          value={formatCurrency(k?.totalRevenue.value)}
          icon={<Wallet size={18} />}
          tone="emerald"
          loading={isLoading}
          href="/admin/settlements"
        />
        <KpiCard
          label="صافي أرباح وريد"
          hint="حصة وريد من الطلبات المُسوّاة"
          value={formatCurrency(k?.platformProfit.value)}
          icon={<Percent size={18} />}
          tone="violet"
          loading={isLoading}
          href="/admin/reports"
        />
        <KpiCard
          label="عدد المرضى"
          value={formatNumber(k?.patients.value)}
          icon={<UserRound size={18} />}
          tone="cyan"
          loading={isLoading}
          href="/admin/patients"
        />
        <KpiCard
          label="المستخدمون النشطون اليوم"
          value={formatNumber(k?.activeUsersToday.value)}
          icon={<Activity size={18} />}
          tone="emerald"
          loading={isLoading}
          href="/admin/monitoring"
        />
        <KpiCard
          label="كل الحسابات"
          value={formatNumber(k?.totalUsers.value)}
          icon={<Users size={18} />}
          tone="blue"
          loading={isLoading}
          href="/admin/users"
        />
        <KpiCard
          label="مبيعات الباقات"
          hint={k ? `${formatNumber(k.packages.count)} باقة — خارج الإيرادات أعلاه` : undefined}
          value={formatCurrency(k?.packages.value)}
          icon={<Crown size={18} />}
          tone="violet"
          loading={isLoading}
          href="/admin/memberships"
        />
        <KpiCard
          label="رضا العملاء"
          value={k?.satisfaction.value ? `${formatNumber(k.satisfaction.value)} / 5` : "—"}
          hint={k?.satisfaction.count ? `${formatNumber(k.satisfaction.count)} تقييم` : undefined}
          icon={<Star size={18} />}
          tone="amber"
          loading={isLoading}
          href="/admin/quality"
        />
      </section>

      <section className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Panel title="الإيرادات خلال آخر 7 أيام" note="بيوم التسوية" className="xl:col-span-2">
          <TrendChart
            data={(data?.revenueTrend ?? []).map((d) => ({
              // The key IS a Baghdad day; reading it as an instant would move it
              // back one for anyone west of UTC.
              label: `${Number(d.date.slice(8, 10))}/${Number(d.date.slice(5, 7))}`,
              value: d.revenue,
            }))}
          />
        </Panel>

        <Panel title="توزيع الطلبات حسب الحالة">
          <DonutChart
            data={orderSlices}
            centerValue={formatNumber(k?.totalOrders.value)}
            centerLabel="إجمالي الطلبات"
          />
          <div className="mt-3">
            <DonutLegend data={orderSlices} />
          </div>
        </Panel>
      </section>

      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Panel title="الإيرادات حسب نوع الخدمة">
          <DonutChart
            data={serviceSlices}
            money
            centerValue={formatCurrency(k?.totalRevenue.value, { symbol: false })}
            centerLabel="د.ع"
          />
          <div className="mt-3">
            <DonutLegend money data={serviceSlices} />
          </div>
        </Panel>

        <Panel title="الشركاء الأعلى دخلاً" note="حصصهم من الطلبات المُسوّاة">
          {data?.topPartners.length ? (
            <ul className="divide-y divide-border">
              {data.topPartners.map((p, i) => (
                <li key={p.partnerId}>
                  <Link
                    href={`/admin/partners/${p.partnerId}`}
                    className="flex items-center gap-3 rounded-lg py-2.5 transition-colors hover:bg-muted/40"
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-muted text-xs font-bold text-muted-foreground">
                      {formatNumber(i + 1)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">
                        {p.name ?? "شريك محذوف"}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {labelOf(PARTNER_TYPE_LABELS, p.type)}
                      </span>
                    </span>
                    <span className="shrink-0 text-sm font-semibold text-foreground">
                      {formatCurrency(p.revenue)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty loading={isLoading} />
          )}
        </Panel>

        <Panel title="الشركاء حسب الحالة">
          {data?.partnersByStatus.length ? (
            <ul className="divide-y divide-border">
              {data.partnersByStatus.map((s) => (
                <li key={s.status} className="flex items-center gap-3 py-2.5">
                  <StatusDot status={s.status} />
                  <span className="flex-1 text-sm text-muted-foreground">
                    {labelOf(PARTNER_STATUS_LABELS, s.status)}
                  </span>
                  <span className="text-sm font-semibold text-foreground">{formatNumber(s.count)}</span>
                  <span className="w-10 text-end text-xs text-muted-foreground">{formatNumber(s.percent)}%</span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty loading={isLoading} />
          )}
        </Panel>
      </section>

      <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Panel title="حالة جميع الخدمات" className="lg:col-span-2" href="/admin/services" linkLabel="إدارة الخدمات">
          {data ? (
            <ul className="grid gap-x-6 sm:grid-cols-2">
              {data.services.map((s) => (
                <li
                  key={s.serviceType}
                  className="flex items-center justify-between gap-3 border-b border-border py-2.5 text-sm"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                        s.live > 0 ? "bg-emerald-500" : s.total > 0 ? "bg-amber-500" : "bg-muted-foreground/30"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="truncate text-foreground">{labelOf(SERVICE_TYPE_LABELS, s.serviceType)}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {s.total === 0
                      ? "غير مضافة لأي شريك"
                      : s.live === 0
                        ? "متوقفة عند كل الشركاء"
                        : `متاحة عند ${formatNumber(s.live)} من ${formatNumber(s.total)}`}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty loading={isLoading} />
          )}
        </Panel>

        <Panel title="الأداء حسب الواجهة">
          {data?.byChannel.length ? (
            <div className="space-y-4">
              {data.byChannel.map((c) => (
                <div key={c.channel}>
                  <div className="mb-1 flex items-center justify-between gap-2 text-sm">
                    <span className="font-medium text-foreground">{labelOf(CHANNEL_LABELS, c.channel)}</span>
                    <span className="font-semibold tabular-nums text-foreground">{formatCurrency(c.revenue)}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary transition-[width] duration-500"
                      style={{ width: `${settledRevenue ? Math.round((c.revenue / settledRevenue) * 100) : 0}%` }}
                    />
                  </div>
                  <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                    {formatNumber(c.orders)} طلب · {formatNumber(c.partners)} شريك نشط
                  </p>
                </div>
              ))}
              <p className="text-xs leading-relaxed text-muted-foreground">
                الشريط حصة الواجهة من الإيراد المُسوّى، والطلبات كل ما ورد منها.
              </p>
            </div>
          ) : (
            <Empty loading={isLoading} />
          )}
        </Panel>
      </section>

      <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Panel title="آخر النشاطات" className="lg:col-span-2" href="/admin/activity" linkLabel="السجل الكامل">
          {data?.recentActivity.length ? (
            <ul className="divide-y divide-border">
              {data.recentActivity.map((a) => (
                <li key={a.id} className="flex items-start gap-3 py-2.5">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm text-foreground">
                      {a.action}
                      {a.subject && !a.action.includes(a.subject) ? ` — ${a.subject}` : ""}
                    </span>
                    <span className="block text-xs text-muted-foreground">{a.user ?? "النظام"}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">{formatRelative(a.at)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty loading={isLoading} />
          )}
        </Panel>

        <div className="space-y-4">
          <Panel title="إنجاز الطلبات">
            <dl className="space-y-3">
              <Stat label="كل الطلبات" value={formatNumber(data?.completion.total)} />
              <Stat label="المكتملة" value={formatNumber(data?.completion.completed)} />
              <Stat
                label="نسبة الإنجاز"
                value={data?.completion.rate != null ? `${formatNumber(data.completion.rate)}%` : "—"}
              />
              <Stat
                label={`أرصدة المرضى لدى وريد${data ? ` (${formatNumber(data.patientWallets.count)} محفظة)` : ""}`}
                value={formatCurrency(data?.patientWallets.totalBalance)}
              />
            </dl>
          </Panel>

          <Panel title="خيارات النظام" href="/admin/features" linkLabel="إدارة الخيارات">
            <ul className="space-y-2">
              {(data?.featureFlags ?? []).map((f) => (
                <li key={f.key} className="flex items-center justify-between gap-2 text-sm">
                  <span className="min-w-0 truncate text-foreground">{f.label}</span>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${
                      f.isEnabled
                        ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                        : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {f.isEnabled ? "مفعّل" : "معلّق"}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </section>
    </div>
  );
}

/* ------------------------------- pieces --------------------------------- */

const TONES = {
  blue: "bg-blue-500/10 text-blue-600 dark:text-blue-400",
  indigo: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400",
  emerald: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  violet: "bg-violet-500/10 text-violet-600 dark:text-violet-400",
  cyan: "bg-cyan-500/10 text-cyan-600 dark:text-cyan-400",
  amber: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
  rose: "bg-rose-500/10 text-rose-600 dark:text-rose-400",
} as const;

function KpiCard({
  label,
  value,
  change,
  hint,
  icon,
  tone,
  loading,
  href,
}: {
  label: string;
  value: string;
  /** Against yesterday. */
  change?: number | null;
  hint?: string;
  icon: React.ReactNode;
  tone: keyof typeof TONES;
  loading?: boolean;
  href: string;
}) {
  return (
    <Link
      href={href}
      className="block rounded-2xl border border-border bg-card p-4 transition-colors hover:border-primary/40"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${TONES[tone]}`}>{icon}</span>
        {/* `!= null` on purpose: the API sends null when yesterday had none. */}
        {change != null ? (
          <span
            className={`flex items-center gap-0.5 text-[11px] font-semibold ${
              change >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"
            }`}
          >
            {change > 0 ? <TrendingUp size={12} /> : change < 0 ? <TrendingDown size={12} /> : null}
            {formatNumber(Math.abs(change))}% عن أمس
          </span>
        ) : null}
      </div>

      {loading ? (
        <div className="h-7 w-24 animate-pulse rounded-lg bg-muted" />
      ) : (
        // Wraps rather than truncates: half a money figure is a wrong one.
        <p className="break-words text-lg font-bold tabular-nums text-foreground sm:text-xl">{value}</p>
      )}
      <p className="mt-0.5 text-xs text-muted-foreground">{label}</p>
      {hint ? <p className="mt-0.5 text-[11px] text-muted-foreground/70">{hint}</p> : null}
    </Link>
  );
}

function Panel({
  title,
  note,
  children,
  className = "",
  href,
  linkLabel,
}: {
  title: string;
  /** What the figures are, where the title alone could be read two ways. */
  note?: string;
  children: React.ReactNode;
  className?: string;
  href?: string;
  linkLabel?: string;
}) {
  return (
    <div className={`rounded-2xl border border-border bg-card p-4 sm:p-5 ${className}`}>
      <div className="mb-4 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">
          {title}
          {note ? <span className="ms-1.5 text-xs font-normal text-muted-foreground">({note})</span> : null}
        </h2>
        {href ? (
          <Link href={href} className="shrink-0 text-xs font-semibold text-primary hover:underline">
            {linkLabel} ←
          </Link>
        ) : null}
      </div>
      {children}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="shrink-0 text-sm font-semibold text-foreground">{value}</dd>
    </div>
  );
}

function StatusDot({ status }: { status: string }) {
  const tone =
    status === "ACTIVE"
      ? "bg-emerald-500"
      : status === "PENDING"
        ? "bg-amber-500"
        : status === "PAUSED"
          ? "bg-blue-500"
          : "bg-destructive";
  return <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${tone}`} />;
}

function Empty({ loading }: { loading?: boolean }) {
  return loading ? (
    <div className="h-24 animate-pulse rounded-xl bg-muted/60" />
  ) : (
    <p className="py-6 text-center text-sm text-muted-foreground">لا توجد بيانات بعد</p>
  );
}
