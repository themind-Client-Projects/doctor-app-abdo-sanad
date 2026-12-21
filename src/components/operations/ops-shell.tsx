"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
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
import { OpsSidebarFooter } from "./ops-sidebar-footer";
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

/**
 * The operations shell — sidebar and header, as `AdminShell` does it.
 *
 * The sidebar was 256px wide on every screen: on a phone it left the page a
 * strip 134px across. It is a drawer below `lg` now, and marks the open page.
 */
export function OpsShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  // Route change closes the drawer, or it covers the page just opened.
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="min-h-screen bg-background print:bg-white" dir="rtl">
      {open ? (
        <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" onClick={() => setOpen(false)} aria-hidden="true" />
      ) : null}

      <aside
        className={cn(
          "fixed inset-y-0 start-0 z-50 flex w-64 flex-col border-e border-border bg-card transition-transform duration-200 print:hidden",
          // Hidden as well as moved: the links of a closed drawer were still
          // reached with Tab.
          open ? "translate-x-0" : "invisible translate-x-full",
          "lg:visible lg:translate-x-0"
        )}
        aria-label="التنقل الرئيسي"
      >
        <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
          <Link href="/operations" className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-lg font-bold text-white">و</span>
            <span className="text-lg font-bold text-foreground">وريد — العمليات</span>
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
                  "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors",
                  active
                    ? "bg-primary font-semibold text-primary-foreground"
                    : "font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <Icon size={18} className="shrink-0" aria-hidden />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>

        <OpsSidebarFooter />
      </aside>

      <div className="flex min-h-screen flex-col lg:ps-64 print:ps-0">
        <OpsHeader onOpenNav={() => setOpen(true)} />
        <main className="min-w-0 flex-1 p-4 sm:p-6">{children}</main>
      </div>
    </div>
  );
}
