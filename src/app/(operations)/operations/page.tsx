"use client";

import Link from "next/link";
import { ArrowLeft, LayoutDashboard } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { KPICards, type KPICardData } from "@/components/dashboard/kpi-cards";
import { PageHeader } from "@/components/data/crud-kit";
import { LoadError, loadFailed } from "@/components/shared/load-error";

// لوحة العمليات — مؤشرات اليوم (req L286-298). Each card opens the list it counts.

type Summary = { role: string; kpis: KPICardData[] };

const SHORTCUTS = [
  { href: "/operations/orders", label: "الطلبات" },
  { href: "/operations/dispatch", label: "توزيع المهام" },
  { href: "/operations/tracking", label: "متابعة التنفيذ" },
  { href: "/operations/calls", label: "الاتصالات" },
];

export default function OperationsPage() {
  const { data, isLoading, error, refetch } = useDashboardData<Summary>({
    url: "/api/dashboard/summary",
    refreshInterval: 30_000,
  });
  const kpis = data?.kpis ?? [];

  return (
    <div className="space-y-5">
      <PageHeader title="لوحة العمليات" subtitle="مؤشرات اليوم — تُحدَّث تلقائياً كل 30 ثانية" icon={LayoutDashboard} />

      {loadFailed(error, kpis.length) ? (
        <LoadError message="تعذّر تحميل المؤشرات" onRetry={() => void refetch()} />
      ) : (
        <KPICards kpis={kpis} isLoading={isLoading} columns={5} />
      )}

      {/* On a phone these are the bar's. */}
      <div className="flex flex-wrap gap-2 max-md:hidden">
        {SHORTCUTS.map((s) => (
          <Link
            key={s.href}
            href={s.href}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3.5 py-2 text-sm text-foreground transition-colors hover:bg-accent"
          >
            {s.label}
            <ArrowLeft size={14} aria-hidden />
          </Link>
        ))}
      </div>
    </div>
  );
}
