"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Clock, Menu, Moon, Sun } from "lucide-react";
import { useDarkMode } from "@/hooks/use-dark-mode";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { useRole } from "@/hooks/use-role";
import { GlobalSearch, NotificationBell } from "@/components/shared/header-menus";
import { formatDateTime, formatNumber } from "@/lib/format";
import { USER_ROLE_LABELS, labelOf } from "@/lib/labels";
import { CHOICES, PRESENCE, type PresenceKey } from "./presence";

// ─────────────────────────────────────────────────────────────
// الشريط العلوي (req L273-284) — اسم الموظف، الدور، الحالة، الطلبات الجديدة،
// المتأخرة، الوقت والتاريخ، البحث، الإشعارات، الوضع الليلي.
//
// It existed and was never mounted, for want of its two counts; and its status
// button changed only the browser it was pressed in.
// ─────────────────────────────────────────────────────────────

type Me = { availability: (typeof CHOICES)[number]; newOrders: number; heldOrders: number };

/** `#WR-0103` in a notice opens that order. */
const orderIn = (n: { body: string }) => {
  const no = /#(WR-\d+)/.exec(n.body)?.[1];
  return no ? `/operations/orders?q=${no}` : null;
};

export function OpsHeader({ onOpenNav }: { onOpenNav: () => void }) {
  const { userName, role } = useRole();
  const { isDark, toggle, mounted } = useDarkMode();
  const { data: me, refetch } = useDashboardData<Me>({ url: "/api/operations/me", refreshInterval: 30_000 });
  const { mutate: setStatus, isPending } = useMutation(
    async (availability: string) =>
      apiFetch("/api/operations/me", { method: "PATCH", body: JSON.stringify({ availability }) }),
    { successMessage: "تغيّرت حالتك — يراها زملاؤك عند تحويل طلب", onSuccess: () => void refetch() }
  );

  const [now, setNow] = useState("");
  useEffect(() => {
    const tick = () => setNow(formatDateTime(new Date()));
    tick();
    const id = setInterval(tick, 30_000);
    return () => clearInterval(id);
  }, []);

  const status: PresenceKey = me?.availability ?? "AVAILABLE";

  return (
    <header className="sticky top-0 z-30 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-card/95 px-3 py-2 backdrop-blur-sm print:hidden sm:px-4">
      <button
        type="button"
        onClick={onOpenNav}
        className="rounded-lg p-2 text-muted-foreground hover:bg-accent lg:hidden"
        aria-label="فتح القائمة"
      >
        <Menu size={20} />
      </button>

      <div className="hidden leading-tight sm:block">
        <span className="block text-sm font-medium text-foreground">{userName}</span>
        <span className="block text-[11px] text-muted-foreground">{role ? labelOf(USER_ROLE_LABELS, role) : ""}</span>
      </div>

      <label className="flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1">
        <span className={`h-2 w-2 shrink-0 rounded-full ${PRESENCE[status].dot}`} aria-hidden />
        <span className="sr-only">حالتك</span>
        <select
          value={status}
          disabled={isPending || !me}
          onChange={(e) => void setStatus(e.target.value)}
          className="bg-transparent text-xs font-medium text-foreground outline-none disabled:opacity-60"
        >
          {CHOICES.map((c) => (
            <option key={c} value={c}>
              {PRESENCE[c].label}
            </option>
          ))}
        </select>
      </label>

      <Count href="/operations/orders?status=NEW" value={me?.newOrders} label="جديدة" tone="blue" />
      <Count href="/operations/orders?status=DELAYED" value={me?.heldOrders} label="معلّقة" tone="red" />

      <span className="hidden items-center gap-1 text-xs text-muted-foreground xl:flex">
        <Clock size={12} aria-hidden />
        {now}
      </span>

      <div className="ms-auto flex items-center gap-1">
        <button
          type="button"
          onClick={toggle}
          aria-label={!mounted ? "تبديل المظهر" : isDark ? "الوضع النهاري" : "الوضع الليلي"}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          {!mounted ? (
            <span className="block h-[18px] w-[18px]" aria-hidden="true" />
          ) : isDark ? (
            <Sun size={18} />
          ) : (
            <Moon size={18} />
          )}
        </button>
        <NotificationBell hrefOf={orderIn} />
      </div>

      {/* Its own line on a phone, where beside the rest it had no width left. */}
      <div className="w-full md:order-none md:w-72">
        <GlobalSearch />
      </div>
    </header>
  );
}

const TONES = {
  blue: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300",
  red: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300",
} as const;

function Count({ href, value, label, tone }: { href: string; value: number | undefined; label: string; tone: keyof typeof TONES }) {
  return (
    <Link
      href={href}
      className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] transition-opacity hover:opacity-80 ${TONES[tone]}`}
    >
      <span className="text-xs font-bold tabular-nums">{value === undefined ? "—" : formatNumber(value)}</span>
      {label}
    </Link>
  );
}
