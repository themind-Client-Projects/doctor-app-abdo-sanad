"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bell } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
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
        className="relative rounded-lg p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <Bell size={18} />
        {total > 0 ? (
          <span className="absolute -top-0.5 end-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold tabular-nums text-destructive-foreground">
            {total > 99 ? "99+" : total}
          </span>
        ) : null}
      </button>

      {open ? (
        <div className="absolute end-0 top-full z-50 mt-1 w-[min(20rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-border bg-card shadow-lg">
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
