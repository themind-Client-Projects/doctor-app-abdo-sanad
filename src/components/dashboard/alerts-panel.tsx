"use client";

import { withRefs } from "@/lib/format";
import Link from "next/link";
import { AlertTriangle, Clock, Calendar, FileWarning, Zap, X } from "lucide-react";
import type { Alert } from "@/types/dashboard";

interface AlertsPanelProps {
  alerts: Alert[];
  onDismiss?: (id: string) => void;
}

const alertConfig: Record<string, { icon: React.ReactNode; label: string; style: string }> = {
  critical: { icon: <AlertTriangle size={16} />, label: "نتيجة حرجة", style: "text-red-600 dark:text-red-400" },
  delay:    { icon: <Clock size={16} />,         label: "تأخير",       style: "text-amber-600 dark:text-amber-400" },
  upcoming: { icon: <Calendar size={16} />,      label: "موعد قريب",   style: "text-sky-600 dark:text-sky-400" },
  missing:  { icon: <FileWarning size={16} />,   label: "وصفة ناقصة",  style: "text-amber-600 dark:text-amber-400" },
  urgent:   { icon: <Zap size={16} />,           label: "طلب عاجل",    style: "text-red-600 dark:text-red-400" },
};

export function AlertsPanel({ alerts, onDismiss }: AlertsPanelProps) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4" dir="rtl">
      <h3 className="mb-1 text-sm font-semibold text-foreground">التنبيهات</h3>
      {alerts.length === 0 ? <p className="py-2 text-center text-sm text-muted-foreground md:py-4">لا تنبيهات</p> : null}
      <div className="divide-y divide-border">
        {alerts.map((alert) => {
          const config = alertConfig[alert.type] || alertConfig.urgent;
          return (
            // One order can raise two alerts: urgent, and late.
            <div key={`${alert.type}-${alert.id}`} className="flex items-center gap-3 py-3 text-sm last:pb-0">
              <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted ${config.style}`}>{config.icon}</span>
              <div className="flex-1 min-w-0">
                {/* The alert's own title: the kind's label called a job on hold «تأخير». */}
                <span className="block text-sm font-semibold text-foreground">{alert.title || config.label}</span>
                <span className="block text-xs text-muted-foreground">{withRefs(alert.description)}</span>
              </div>
              {alert.href ? (
                <Link
                  href={alert.href}
                  aria-label={`فتح — ${alert.description}`}
                  className="inline-flex h-10 shrink-0 items-center self-center rounded-lg border border-border bg-card px-3 text-xs font-semibold md:h-8"
                >
                  فتح
                </Link>
              ) : null}
              {onDismiss && (
                <button onClick={() => onDismiss(alert.id)} className="flex-shrink-0 opacity-60 hover:opacity-100 transition-opacity" aria-label="إغلاق">
                  <X size={14} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
