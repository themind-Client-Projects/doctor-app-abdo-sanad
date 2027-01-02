"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { GlobalSearch, NotificationBell } from "@/components/shared/header-menus";
import { StaffHeader } from "@/components/shared/staff-header";
import { formatDateTime, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CHOICES, PRESENCE, type PresenceKey } from "./presence";

// ─────────────────────────────────────────────────────────────
// الشريط العلوي (req L273-284) — الحالة، الطلبات الجديدة، المتأخرة، الوقت
// والتاريخ، البحث، الإشعارات، الوضع الليلي.
//
// On a phone the status is in the account menu with its dot on the avatar, and
// the new orders are counted on the bottom bar's own tab.
// ─────────────────────────────────────────────────────────────

type Me = { availability: (typeof CHOICES)[number]; newOrders: number; heldOrders: number };

/** `#WR-0103` in a notice opens that order. */
const orderIn = (n: { body: string }) => {
  const no = /#(WR-\d+)/.exec(n.body)?.[1];
  return no ? `/operations/orders?q=${no}` : null;
};

export function OpsHeader({ onOpenNav }: { onOpenNav: () => void }) {
  const { data: me, refetch } = useDashboardData<Me>({ url: "/api/operations/me", refreshInterval: 30_000 });
  const { mutate: setStatus, isPending } = useMutation(
    async (availability: string) =>
      apiFetch("/api/operations/me", { method: "PATCH", body: JSON.stringify({ availability }) }),
    { successMessage: "تغيّرت حالتك — يراها زملاؤك عند تحويل طلب", onSuccess: () => void refetch() }
  );

  const status: PresenceKey = me?.availability ?? "AVAILABLE";
  const presence = (
    <Presence value={status} disabled={isPending || !me} onChange={(v) => void setStatus(v)} />
  );

  return (
    <StaffHeader
      home="/operations"
      title="مركز العمليات"
      onMenu={onOpenNav}
      search={<GlobalSearch />}
      phoneSearch
      status={
        <>
          <Clock />
          <Count href="/operations/orders?status=NEW" value={me?.newOrders} label="جديدة" dot="bg-sky-500" />
          <Count href="/operations/orders?status=DELAYED" value={me?.heldOrders} label="معلّقة" dot="bg-red-500" />
          {presence}
        </>
      }
      bell={<NotificationBell hrefOf={orderIn} />}
      accountTop={
        <>
          <p className="mb-2 text-xs text-muted-foreground">حالتك عند زملائك</p>
          {presence}
        </>
      }
      accountDot={PRESENCE[status].dot}
      settingsHref="/operations/account"
      settingsLabel="حسابي وكلمة المرور"
    />
  );
}

/** The three an employee sets, all in sight. */
function Presence({ value, disabled, onChange }: { value: PresenceKey; disabled: boolean; onChange: (v: string) => void }) {
  return (
    <div role="radiogroup" aria-label="حالتك" className="flex rounded-full bg-muted p-0.5">
      {CHOICES.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          disabled={disabled}
          onClick={() => value !== c && onChange(c)}
          className={cn(
            "flex h-10 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium transition-colors disabled:opacity-60 md:h-8",
            value === c ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
          )}
        >
          {value === c ? <span className={cn("h-2 w-2 shrink-0 rounded-full", PRESENCE[c].dot)} aria-hidden /> : null}
          {PRESENCE[c].label}
        </button>
      ))}
    </div>
  );
}

function Clock() {
  const [now, setNow] = useState("");
  useEffect(() => {
    const tick = () => setNow(formatDateTime(new Date()));
    tick();
    const id = setInterval(tick, 30_000);
    return () => clearInterval(id);
  }, []);
  return <span className="hidden whitespace-nowrap text-xs tabular-nums text-muted-foreground 2xl:inline">{now}</span>;
}

function Count({ href, value, label, dot }: { href: string; value: number | undefined; label: string; dot: string }) {
  return (
    <Link
      href={href}
      className="flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <span className={cn("h-2 w-2 rounded-full", value ? dot : "bg-muted-foreground/30")} aria-hidden />
      <span className="text-sm font-bold tabular-nums text-foreground">{value === undefined ? "—" : formatNumber(value)}</span>
      {label}
    </Link>
  );
}
