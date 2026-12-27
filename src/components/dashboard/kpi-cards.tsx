"use client";

import Link from "next/link";
import {
  TrendingUp,
  TrendingDown,
  Users,
  UserCheck,
  Calendar,
  Wallet,
  FlaskConical,
  Loader2,
  CheckCircle2,
  FileText,
  ClipboardList,
  Truck,
  ScanLine,
  XCircle,
  AlertTriangle,
  MapPin,
  Video,
  Droplets,
} from "lucide-react";
import { formatNumber } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// KPI Card Types
// ─────────────────────────────────────────────────────────────

export interface KPICardData {
  key: string;
  label: string;
  value: number;
  change?: number | null;
  color: "blue" | "green" | "yellow" | "purple" | "red";
  icon: string;
  href: string;
  isCurrency?: boolean;
}

interface KPICardsProps {
  kpis: KPICardData[];
  isLoading?: boolean;
  currency?: string;
  /** Widest breakpoint's column count. Operations shows 10 cards, not 4. */
  columns?: 4 | 5;
}

// ─────────────────────────────────────────────────────────────
// Icon mapping
// ─────────────────────────────────────────────────────────────

const iconMap: Record<string, React.ReactNode> = {
  users: <Users size={22} />,
  "user-check": <UserCheck size={22} />,
  calendar: <Calendar size={22} />,
  wallet: <Wallet size={22} />,
  flask: <FlaskConical size={22} />,
  loader: <Loader2 size={22} />,
  "check-circle": <CheckCircle2 size={22} />,
  "file-text": <FileText size={22} />,
  clipboard: <ClipboardList size={22} />,
  truck: <Truck size={22} />,
  scan: <ScanLine size={22} />,
  // Operations KPIs — without these the ten cards fall through to no icon.
  "x-circle": <XCircle size={22} />,
  "alert-triangle": <AlertTriangle size={22} />,
  "map-pin": <MapPin size={22} />,
  video: <Video size={22} />,
  droplets: <Droplets size={22} />,
};

// ─────────────────────────────────────────────────────────────
// Color configurations
// ─────────────────────────────────────────────────────────────

// The colour is the icon's alone: ten tinted cards on one screen said nothing
// louder than each other.
const ICON_STYLES: Record<string, string> = {
  blue: "bg-blue-500/10 text-blue-600 dark:text-blue-400",
  green: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  yellow: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
  purple: "bg-purple-500/10 text-purple-600 dark:text-purple-400",
  red: "bg-red-500/10 text-red-600 dark:text-red-400",
};

// ─────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────

export function KPICards({ kpis, isLoading, currency = "د.ع", columns = 4 }: KPICardsProps) {
  // Written out rather than interpolated — Tailwind only ships classes it can
  // see as literals in the source.
  const gridClass =
    columns === 5
      ? "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 sm:gap-4"
      : "grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4";

  // Loading skeleton — as many placeholders as the row actually holds, so the
  // layout does not jump when the data lands.
  if (isLoading) {
    return (
      <div className={gridClass} dir="rtl">
        {Array.from({ length: columns === 5 ? 10 : 4 }, (_, i) => i).map((i) => (
          <div key={i} className="animate-pulse rounded-2xl border border-border bg-card p-3.5 sm:p-5">
            <div className="mb-2 flex items-center justify-between sm:mb-4">
              <div className="h-4 w-20 rounded bg-muted" />
              <div className="h-10 w-10 rounded-lg bg-muted" />
            </div>
            <div className="h-8 w-24 rounded bg-muted mb-2" />
            <div className="h-3 w-16 rounded bg-muted" />
          </div>
        ))}
      </div>
    );
  }

  // Format number with Arabic locale
  const formatValue = (value: number, isCurrency?: boolean) => {
    if (isCurrency) {
      return `${formatNumber(value)} ${currency}`;
    }
    return formatNumber(value);
  };

  return (
    <div className={gridClass} dir="rtl">
      {kpis.map((kpi) => {
        const iconStyle = ICON_STYLES[kpi.color] ?? ICON_STYLES.blue;

        return (
          <Link
            key={kpi.key}
            href={kpi.href}
            className={`flex min-w-0 flex-col rounded-2xl border border-border bg-card p-3.5 transition-colors hover:border-primary/40 sm:block sm:p-5`}
          >
            {/* Header: label + icon */}
            <div className="mb-2 flex items-start justify-between gap-2 sm:mb-4 sm:items-center sm:gap-3">
              <span className="min-w-0 text-[13px] font-medium leading-snug text-muted-foreground sm:text-sm">
                {kpi.label}
              </span>
              <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl sm:h-10 sm:w-10 max-sm:[&_svg]:h-[18px] max-sm:[&_svg]:w-[18px] ${iconStyle}`}>
                {iconMap[kpi.icon] || <Users size={22} />}
              </div>
            </div>

            {/* Value */}
            <div className={`mt-auto font-bold tabular-nums sm:mb-1 sm:text-3xl ${kpi.isCurrency ? "text-lg" : "text-2xl"} text-foreground`}>
              {formatValue(kpi.value, kpi.isCurrency)}
            </div>

            {/* Trend */}
            {kpi.change != null && (
              <div className="flex items-center gap-1">
                {kpi.change >= 0 ? (
                  <span className="flex items-center gap-0.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                    <TrendingUp size={12} />
                    +{kpi.change}%
                  </span>
                ) : (
                  <span className="flex items-center gap-0.5 text-xs font-semibold text-red-600 dark:text-red-400">
                    <TrendingDown size={12} />
                    {kpi.change}%
                  </span>
                )}
                <span className="mr-1 text-[11px] text-muted-foreground">
                  مقارنة بالأمس
                </span>
              </div>
            )}
          </Link>
        );
      })}
    </div>
  );
}
