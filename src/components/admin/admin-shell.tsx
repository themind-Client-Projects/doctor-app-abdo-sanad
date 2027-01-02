"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Building2,
  Crown,
  FileText,
  Handshake,
  LayoutDashboard,
  Megaphone,
  PercentSquare,
  Receipt,
  TicketPercent,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { AdminInboxBell } from "./admin-inbox-bell";
import { ADMIN_NAV } from "./admin-nav";
import { StaffBottomNav, type NavLink, type QuickAction } from "@/components/shared/staff-bottom-nav";
import { StaffHeader } from "@/components/shared/staff-header";
import { cn } from "@/lib/utils";

const LINKS: readonly [NavLink, NavLink, NavLink] = [
  { label: "الرئيسية", href: "/admin", icon: LayoutDashboard },
  { label: "الشركاء", href: "/admin/partners", icon: Handshake },
  { label: "المرضى", href: "/admin/patients", icon: Users },
];

/** Each opens the form of the screen it names. */
const QUICK: readonly QuickAction[] = [
  { label: "إضافة شريك", href: "/admin/partners?new=1", icon: Handshake },
  { label: "إضافة مستخدم", href: "/admin/users?new=1", icon: UserPlus },
  { label: "خدمة جديدة", href: "/admin/services?new=1", icon: FileText },
  { label: "عرض جديد", href: "/admin/offers?new=1", icon: PercentSquare },
  { label: "كوبون جديد", href: "/admin/coupons?new=1", icon: TicketPercent },
  { label: "إعلان جديد", href: "/admin/banners?new=1", icon: Megaphone },
  { label: "فاتورة جديدة", href: "/admin/invoices?new=1", icon: Receipt },
  { label: "منح عضوية", href: "/admin/memberships?new=1", icon: Crown },
  { label: "مجمع جديد", href: "/admin/complexes?new=1", icon: Building2 },
];

/**
 * Admin shell — sidebar + header.
 *
 * Replaces a fixed 256px sidebar that had no responsive classes at all, so at
 * 360px it covered 71% of the viewport and left the content a 104px column.
 * The sidebar is now a drawer below `lg`, and the collapse state lives here
 * rather than inside the sidebar, where it used to desync from a hardcoded
 * content offset.
 */
export function AdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [navOpen, setNavOpen] = useState(false);

  // Route change should close the drawer, or navigating on a phone leaves the
  // overlay covering the page you just opened.
  useEffect(() => setNavOpen(false), [pathname]);

  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setNavOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [navOpen]);

  return (
    <div className="staff min-h-screen bg-muted/30 print:bg-white" dir="rtl">
      <AdminSidebar open={navOpen} onClose={() => setNavOpen(false)} pathname={pathname} />

      {/* Offset on the START side — the sidebar docks right in RTL.
          Only applied once it is actually docked. */}
      <div className="lg:ps-72 print:ps-0">
        <StaffHeader
          home="/admin"
          title="لوحة المدير العام"
          onMenu={() => setNavOpen(true)}
          bell={<AdminInboxBell />}
          settingsHref="/admin/account"
          settingsLabel="حسابي وكلمة المرور"
        />
        {/* Clear of the bottom bar on a phone. */}
        <main className="mx-auto max-w-[1600px] p-4 pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] sm:p-6 md:pb-6 print:p-0">
          {children}
        </main>
      </div>

      <StaffBottomNav links={LINKS} centre={QUICK} onMore={() => setNavOpen(true)} moreOpen={navOpen} />
    </div>
  );
}

function AdminSidebar({
  open,
  onClose,
  pathname,
}: {
  open: boolean;
  onClose: () => void;
  pathname: string;
}) {
  return (
    <>
      {/* Scrim — drawer only, never on desktop */}
      {open ? (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      ) : null}

      <aside
        className={cn(
          "fixed inset-y-0 start-0 z-50 flex w-72 flex-col border-e border-border bg-card transition-transform duration-200 print:hidden",
          // Off-canvas by default; docked from lg up. Transforms are physical,
          // not direction-aware, so +X pushes a right-docked panel off-screen.
          // Hidden as well as moved: the links of a closed drawer were still
          // reached with Tab.
          open ? "translate-x-0" : "invisible translate-x-full",
          "lg:visible lg:translate-x-0"
        )}
        aria-label="التنقل الرئيسي"
      >
        <div className="flex h-16 shrink-0 items-center justify-between border-b border-border px-4">
          <Link href="/admin" className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-lg font-bold text-primary-foreground">
              س
            </span>
            <span className="leading-tight">
              <span className="block text-sm font-bold text-foreground">سند</span>
              <span className="block text-[11px] text-muted-foreground">لوحة المدير العام</span>
            </span>
          </Link>

          <button
            onClick={onClose}
            className="rounded-lg p-2 text-muted-foreground hover:bg-accent lg:hidden"
            aria-label="إغلاق القائمة"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
          {ADMIN_NAV.map((group) => (
            <div key={group.title}>
              <p className="mb-1.5 px-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/70">
                {group.title}
              </p>
              <ul className="space-y-0.5">
                {group.items.map((item) => {
                  const active =
                    item.href === "/admin"
                      ? pathname === "/admin"
                      : pathname === item.href || pathname.startsWith(`${item.href}/`);
                  const Icon = item.icon;

                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "flex items-center gap-3 rounded-xl px-3 py-3 text-sm transition-colors lg:py-2",
                          active
                            ? "bg-primary/10 font-semibold text-primary"
                            : "text-muted-foreground hover:bg-accent hover:text-foreground"
                        )}
                      >
                        <Icon size={17} className="shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

      </aside>
    </>
  );
}
