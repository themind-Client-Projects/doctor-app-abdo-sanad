"use client";

import { Activity, AlertTriangle, ClipboardList, Database, Server, Shield, Users } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { PageHeader, Pill, StatTile } from "@/components/data/crud-kit";
import { formatDateTime, formatNumber, formatRelative } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// Section 8: مراقبة النظام (req L247-254)
// سرعة الخادم، عدد المستخدمين، الطلبات المباشرة، الأخطاء، النسخ الاحتياطية، السجل الأمني
//
// A failed call says so. This page used to draw a pulsing «مباشر», «0ms» and
// «ممتاز» from the absence of an answer — a green light from a dead server.
// ─────────────────────────────────────────────────────────────

type Monitoring = {
  dbLatencyMs: number;
  onlineNow: number;
  seenToday: number;
  openOrders: number;
  activityLast24h: number;
  errors: {
    last24h: number;
    latest: { id: string; at: string; method: string; path: string; message: string; requestId: string | null }[];
  };
  security: {
    failedLoginsLastHour: number;
    latest: { id: string; at: string; action: string; subject: string | null; user: { name: string | null } | null }[];
  };
  lastBackup: string | null;
};

/** Where a database answer starts to be felt on screen. */
const SLOW_MS = 200;

export default function MonitoringPage() {
  const { data, isLoading, error, refetch } = useDashboardData<Monitoring>({
    url: "/api/system-monitoring",
    refreshInterval: 15_000,
  });

  const up = Boolean(data) && !error;

  return (
    <div className="space-y-5">
      <PageHeader title="مراقبة النظام" subtitle="تُحدَّث كل 15 ثانية" icon={Server} />

      <div
        role="status"
        className={`flex flex-wrap items-center gap-2 text-xs font-medium ${
          error ? "text-destructive" : up ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"
        }`}
      >
        <span
          className={`h-2.5 w-2.5 rounded-full ${
            error ? "bg-destructive" : up ? "animate-pulse bg-emerald-500" : "bg-muted-foreground/40"
          }`}
          aria-hidden="true"
        />
        {error ? "الخادم لا يستجيب" : up ? "متصل" : "جاري الاتصال..."}
        {error ? (
          <button type="button" onClick={() => void refetch()} className="rounded-lg border border-destructive/30 px-2.5 py-1 hover:bg-destructive/10">
            إعادة المحاولة
          </button>
        ) : null}
        {error && data ? <span className="text-muted-foreground">الأرقام أدناه من آخر اتصال ناجح</span> : null}
      </div>

      {isLoading ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-2xl border border-border bg-card" />
          ))}
        </div>
      ) : data ? (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <StatTile
              label="سرعة قاعدة البيانات"
              value={`${formatNumber(data.dbLatencyMs)} مللي ثانية`}
              hint={data.dbLatencyMs < SLOW_MS ? "سريعة" : "بطيئة"}
              icon={Database}
            />
            <StatTile
              label="متصلون الآن"
              value={formatNumber(data.onlineNow)}
              hint={`${formatNumber(data.seenToday)} مستخدم اليوم`}
              icon={Users}
              href="/admin/users"
            />
            <StatTile
              label="الطلبات المباشرة"
              value={formatNumber(data.openOrders)}
              hint="مفتوحة لم تكتمل بعد"
              icon={ClipboardList}
              href="/operations/orders"
            />
            <StatTile
              label="الأخطاء خلال 24 ساعة"
              value={formatNumber(data.errors.last24h)}
              hint="طلبات فشل الخادم في تنفيذها"
              icon={AlertTriangle}
            />
            <StatTile
              label="محاولات دخول فاشلة"
              value={formatNumber(data.security.failedLoginsLastHour)}
              hint="خلال آخر ساعة"
              icon={Shield}
            />
            <StatTile
              label="النشاطات خلال 24 ساعة"
              value={formatNumber(data.activityLast24h)}
              icon={Activity}
              href="/admin/activity"
            />
          </div>

          <section className="rounded-2xl border border-border bg-card p-4">
            <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
              <Database size={16} aria-hidden="true" /> النسخ الاحتياطية
              <Pill>لا تُقاس من هنا</Pill>
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              النسخ يأخذها مزوّد قاعدة البيانات ولا يصل خبرها إلى التطبيق. تُراجَع من لوحة المزوّد نفسه.
            </p>
          </section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="rounded-2xl border border-border bg-card p-4">
              <h2 className="mb-3 text-sm font-semibold text-foreground">آخر الأخطاء</h2>
              {data.errors.latest.length ? (
                <ul className="divide-y divide-border">
                  {data.errors.latest.map((e) => (
                    <li key={e.id} className="py-2.5">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 truncate font-mono text-xs text-foreground" dir="ltr">
                          {e.method} {e.path}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground">{formatRelative(e.at)}</span>
                      </div>
                      {/* The technical text, for whoever fixes it. */}
                      <p className="mt-0.5 break-all text-start font-mono text-[11px] text-muted-foreground" dir="ltr">
                        {e.message}
                        {e.requestId ? ` #${e.requestId.slice(0, 8)}` : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-6 text-center text-sm text-muted-foreground">لا أخطاء مسجّلة</p>
              )}
            </section>

            <section className="rounded-2xl border border-border bg-card p-4">
              <h2 className="mb-3 text-sm font-semibold text-foreground">السجل الأمني</h2>
              {data.security.latest.length ? (
                <ul className="divide-y divide-border">
                  {data.security.latest.map((s) => (
                    <li key={s.id} className="flex items-start justify-between gap-3 py-2.5">
                      <span className="min-w-0">
                        <span className="block text-sm text-foreground">
                          {s.action}
                          {s.subject ? ` — ${s.subject}` : ""}
                        </span>
                        <span className="block text-xs text-muted-foreground">{s.user?.name ?? "—"}</span>
                      </span>
                      <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(s.at)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  لا تغييرات على كلمات المرور أو الأدوار أو الحسابات بعد
                </p>
              )}
            </section>
          </div>
        </>
      ) : null}
    </div>
  );
}
