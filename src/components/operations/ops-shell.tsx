"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  CalendarPlus,
  ClipboardList,
  Droplets,
  FileHeart,
  FileText,
  FlaskConical,
  Image as ImageIcon,
  LayoutDashboard,
  Phone,
  Pill,
  Route,
  ScanLine,
  Send,
  Stamp,
  Stethoscope,
  X,
} from "lucide-react";
import { OpsHeader } from "./ops-header";
import { StaffBottomNav, type QuickAction } from "@/components/shared/staff-bottom-nav";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { cn } from "@/lib/utils";

const MENU = [
  { label: "الرئيسية", icon: LayoutDashboard, href: "/operations" },
  { label: "الطلبات", icon: ClipboardList, href: "/operations/orders" },
  { label: "التوزيع", icon: Send, href: "/operations/dispatch" },
  { label: "المتابعة", icon: Route, href: "/operations/tracking" },
  { label: "الملف الطبي", icon: FileHeart, href: "/operations/medical" },
  { label: "الاتصالات", icon: Phone, href: "/operations/calls" },
  { label: "بنك الدم", icon: Droplets, href: "/operations/blood-bank" },
  { label: "سند", icon: Stethoscope, href: "/operations/sanad" },
  { label: "المختبر", icon: FlaskConical, href: "/operations/lab" },
  { label: "الأشعة", icon: ScanLine, href: "/operations/radiology" },
  { label: "الصيدليات", icon: Pill, href: "/operations/pharmacy" },
  { label: "طلبات الأطباء", icon: FileText, href: "/operations/doctor-requests" },
  { label: "صور المجمعات", icon: ImageIcon, href: "/operations/complexes" },
  // #19/#29 — letterheads, managed by operations and the admin.
  { label: "الترويسات", icon: Stamp, href: "/operations/letterheads" },
] as const;

/** What the call centre starts, under its thumb. */
const QUICK: readonly QuickAction[] = [
  { label: "طلب هاتفي", icon: CalendarPlus, href: "/operations/orders?new=1" },
  { label: "توزيع الطلبات", icon: Send, href: "/operations/dispatch" },
  { label: "الاتصالات", icon: Phone, href: "/operations/calls" },
  { label: "طلب بنك الدم", icon: Droplets, href: "/operations/blood-bank?new=1" },
  { label: "طلبات الأطباء", icon: FileText, href: "/operations/doctor-requests" },
  { label: "الملف الطبي", icon: FileHeart, href: "/operations/medical" },
];

/**
 * The operations shell — sidebar and header, as `AdminShell` does it.
 *
 * The sidebar was 256px wide on every screen: on a phone it left the page a
 * strip 134px across. It is a drawer below `lg` now, and marks the open page.
 */
export function OpsShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // The header's own request — one answer between them.
  const { data: me } = useDashboardData<{ newOrders: number }>({ url: "/api/operations/me" });

  // Route change closes the drawer, or it covers the page just opened.
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="staff min-h-screen bg-muted/30 print:bg-white md:bg-background" dir="rtl">
      {open ? (
        <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" onClick={() => setOpen(false)} aria-hidden="true" />
      ) : null}

      <aside
        className={cn(
          "fixed inset-y-0 start-0 z-50 flex w-72 flex-col lg:w-64 border-e border-border bg-card transition-transform duration-200 print:hidden",
          // Hidden as well as moved: the links of a closed drawer were still
          // reached with Tab.
          open ? "translate-x-0" : "invisible translate-x-full",
          "lg:visible lg:translate-x-0"
        )}
        aria-label="التنقل الرئيسي"
      >
        <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
          <Link href="/operations" className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-lg font-bold text-primary-foreground">و</span>
            <span className="leading-tight">
              <span className="block text-sm font-bold text-foreground">وريد</span>
              <span className="block text-[11px] text-muted-foreground">مركز العمليات</span>
            </span>
          </Link>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-lg p-2 text-muted-foreground hover:bg-accent lg:hidden"
            aria-label="إغلاق القائمة"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="flex flex-1 flex-col gap-1 overflow-y-auto p-3">
          {MENU.map(({ label, icon: Icon, href }) => {
            const active = href === "/operations" ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-3 rounded-lg px-3 py-3 text-sm transition-colors lg:py-2.5",
                  active
                    ? "bg-primary/10 font-semibold text-primary"
                    : "font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <Icon size={18} className="shrink-0" aria-hidden />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>

      </aside>

      <div className="flex min-h-screen flex-col lg:ps-64 print:ps-0">
        <OpsHeader onOpenNav={() => setOpen(true)} />
        {/* Clear of the bottom bar on a phone. */}
        <main className="min-w-0 flex-1 p-4 pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] sm:p-6 md:pb-6 print:p-0">
          {children}
        </main>
      </div>

      <StaffBottomNav
        links={[
          { label: "الرئيسية", href: "/operations", icon: LayoutDashboard },
          { label: "الطلبات", href: "/operations/orders", icon: ClipboardList, badge: me?.newOrders },
          { label: "المتابعة", href: "/operations/tracking", icon: Route },
        ]}
        centre={QUICK}
        onMore={() => setOpen(true)}
        moreOpen={open}
      />
    </div>
  );
}
