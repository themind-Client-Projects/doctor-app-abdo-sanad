"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bell } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { HeaderCount, headerButton } from "@/components/shared/staff-header";
import { formatNumber } from "@/lib/format";

type Inbox = { items: { key: string; label: string; count: number; href: string }[]; total: number };

/**
 * بانتظارك — the work that waits for the owner, counted from the rows
 * themselves. An entry goes when the work is done; there is nothing to mark
 * as read.
 */
export function AdminInboxBell() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { data, error, refetch } = useDashboardData<Inbox>({
    url: "/api/dashboard/admin-inbox",
    refreshInterval: 60_000,
  });

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const total = data?.total ?? 0;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          // Approving something and coming back should not show it for a minute.
          if (!open) void refetch();
        }}
        aria-expanded={open}
        aria-label={total > 0 ? `بانتظارك: ${total}` : "لا شيء بانتظارك"}
        className={headerButton}
      >
        <Bell size={20} />
        <HeaderCount count={total} />
      </button>

      {open ? (
        <div className="fixed inset-x-3 top-[3.75rem] z-50 overflow-hidden rounded-2xl md:absolute md:inset-x-auto md:end-0 md:top-full md:mt-1.5 md:w-80 border border-border bg-card shadow-lg">
          <p className="border-b border-border px-4 py-2.5 text-sm font-semibold text-foreground">بانتظارك</p>
          {error && !data ? (
            <p className="px-4 py-6 text-center text-sm text-destructive">تعذّر التحميل</p>
          ) : data?.items.length ? (
            <ul className="divide-y divide-border">
              {data.items.map((item) => (
                <li key={item.key}>
                  <Link
                    href={item.href}
                    onClick={() => setOpen(false)}
                    className="flex items-center justify-between gap-3 px-4 py-3 text-sm text-foreground transition-colors hover:bg-accent"
                  >
                    {item.label}
                    <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-bold tabular-nums text-primary">
                      {formatNumber(item.count)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              {data ? "لا شيء بانتظارك الآن" : "جاري التحميل..."}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
