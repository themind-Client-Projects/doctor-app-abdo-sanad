"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { signOut } from "next-auth/react";
import { LogOut, Menu, Moon, Search, Settings, Sun, X } from "lucide-react";
import { useDarkMode } from "@/hooks/use-dark-mode";
import { useRole } from "@/hooks/use-role";
import { USER_ROLE_LABELS, labelOf } from "@/lib/labels";
import { cn } from "@/lib/utils";

// ─────────────────────────────────────────────────────────────
// The one header of the three staff portals.
//
// Each had drawn its own: the employee's put a status box, two coloured
// counters, a search and a bell in 390px. Here every screen reads the same —
// where you are on one side, then search, notices and your account.
// ─────────────────────────────────────────────────────────────

/** The round target every header control shares. */
export const headerButton =
  "relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";

/** A count that sits on its icon, not in the corner of the button. */
export function HeaderCount({ count }: { count: number }) {
  if (count < 1) return null;
  return (
    <span
      aria-hidden
      className="absolute end-1 top-0.5 flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold leading-none tabular-nums text-destructive-foreground ring-2 ring-card"
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

export function StaffHeader({
  home,
  title,
  onMenu,
  search,
  phoneSearch = false,
  status,
  bell,
  accountTop,
  accountDot,
  settingsHref,
  settingsLabel,
}: {
  home: string;
  /** The portal, or the clinic. From `lg` up the sidebar says it. */
  title: string;
  onMenu: () => void;
  search?: React.ReactNode;
  /** Offers the search on a phone too, where no list of the screen has its own. */
  phoneSearch?: boolean;
  /** Beside the bell, from `md` up. */
  status?: React.ReactNode;
  bell: React.ReactNode;
  /** The first thing in the account menu on a phone. */
  accountTop?: React.ReactNode;
  /** A colour on the avatar: what colleagues see. */
  accountDot?: string;
  settingsHref?: string;
  /** «الإعدادات» unless the screen is only the account. */
  settingsLabel?: string;
}) {
  const [searching, setSearching] = useState(false);
  const { isDark, toggle, mounted } = useDarkMode();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (searching) box.current?.querySelector("input")?.focus();
  }, [searching]);

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-border bg-card/95 px-4 backdrop-blur-sm print:hidden sm:px-6 md:h-16 md:gap-3" dir="rtl">
      <button type="button" onClick={onMenu} aria-label="فتح القائمة" className={cn(headerButton, "hidden md:flex lg:hidden")}>
        <Menu size={20} />
      </button>
      <Link href={home} className={cn("flex h-10 min-w-0 flex-1 items-center gap-2.5 md:flex-none lg:hidden", searching && "max-md:hidden")}>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground">س</span>
        <span className="truncate text-[15px] font-bold text-foreground">{title}</span>
      </Link>

      {search ? (
        // The key empties the box when it is closed.
        <div ref={box} key={searching ? "open" : "closed"} className={cn("min-w-0 flex-1 md:max-w-sm", searching ? "" : "max-md:hidden")}>
          {search}
        </div>
      ) : null}

      <div className="ms-auto flex shrink-0 items-center gap-0.5 md:gap-1.5">
        {status ? <div className="hidden items-center gap-3 pe-2 md:flex">{status}</div> : null}
        {search && phoneSearch ? (
          <button
            type="button"
            onClick={() => setSearching((v) => !v)}
            aria-expanded={searching}
            aria-label={searching ? "إغلاق البحث" : "البحث الشامل"}
            className={cn(headerButton, "md:hidden")}
          >
            {searching ? <X size={20} /> : <Search size={20} />}
          </button>
        ) : null}
        <div className={cn("flex items-center gap-0.5 md:gap-1.5", searching && "max-md:hidden")}>
          <button
            type="button"
            onClick={toggle}
            // The theme is unknown on the server; a guess there breaks hydration.
            aria-label={!mounted ? "تبديل المظهر" : isDark ? "الوضع النهاري" : "الوضع الليلي"}
            className={cn(headerButton, "hidden md:flex")}
          >
            {!mounted ? <span className="h-5 w-5" aria-hidden /> : isDark ? <Sun size={19} /> : <Moon size={19} />}
          </button>
          {bell}
          <AccountMenu top={accountTop} dot={accountDot} settingsHref={settingsHref} settingsLabel={settingsLabel} isDark={isDark} onTheme={toggle} />
        </div>
      </div>
    </header>
  );
}

/** Who is signed in, and the way out — the same place on every screen. */
function AccountMenu({
  top,
  dot,
  settingsHref,
  settingsLabel = "الإعدادات",
  isDark,
  onTheme,
}: {
  top?: React.ReactNode;
  dot?: string;
  settingsHref?: string;
  settingsLabel?: string;
  isDark: boolean;
  onTheme: () => void;
}) {
  const { userName, role } = useRole();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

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

  const item =
    "flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent md:min-h-10";

  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label="حسابي" className={headerButton}>
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary">
          {userName?.replace(/^د\.\s*/, "").charAt(0) || "؟"}
        </span>
        {dot ? <span className={cn("absolute bottom-1 end-1 h-2.5 w-2.5 rounded-full ring-2 ring-card", dot)} aria-hidden /> : null}
      </button>

      {open ? (
        <div className="absolute end-0 top-full z-50 mt-1.5 w-64 rounded-2xl border border-border bg-card p-1.5 shadow-lg">
          <div className="px-3 pb-2.5 pt-2">
            <p className="truncate text-sm font-bold text-foreground">{userName}</p>
            <p className="text-xs text-muted-foreground">{role ? labelOf(USER_ROLE_LABELS, role) : ""}</p>
          </div>
          {top ? <div className="border-t border-border px-3 py-3 md:hidden">{top}</div> : null}
          <div className="border-t border-border pt-1.5">
            <button type="button" onClick={onTheme} className={cn(item, "md:hidden")}>
              {isDark ? <Sun size={17} /> : <Moon size={17} />}
              {isDark ? "الوضع النهاري" : "الوضع الليلي"}
            </button>
            {settingsHref ? (
              <Link href={settingsHref} onClick={() => setOpen(false)} className={item}>
                <Settings size={17} />
                {settingsLabel}
              </Link>
            ) : null}
            <button
              type="button"
              onClick={() => void signOut({ callbackUrl: "/login" })}
              className={cn(item, "text-destructive hover:bg-destructive/10")}
            >
              <LogOut size={17} />
              تسجيل الخروج
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
