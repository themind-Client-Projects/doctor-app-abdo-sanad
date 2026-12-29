"use client";

import { useMemo } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import {
  LayoutDashboard,
  ClipboardList,
  Users,
  Wallet,
  Bell,
  Settings,
  Menu,
  PanelRightClose,
  X,
  FlaskConical,
  Pill,
  Truck,
  Stethoscope,
  ScanLine,
  Share2,
  Inbox,
  BadgePercent,
  Package,
} from "lucide-react";
import { usePartnerMe } from "@/hooks/use-partner-me";

interface SidebarProps {
  role: string;
  entityName: string;
  /** Icons only, on a wide screen. */
  collapsed: boolean;
  onToggle: () => void;
  /** The drawer, on a narrow one. */
  open: boolean;
  onClose: () => void;
}

const roleMenus: Record<string, { label: string; icon: React.ReactNode; href: string }[]> = {
  DOCTOR: [
    { label: "الرئيسية", icon: <LayoutDashboard size={20} />, href: "/dashboard" },
    { label: "المرضى", icon: <Users size={20} />, href: "/dashboard/patients" },
    { label: "المواعيد", icon: <ClipboardList size={20} />, href: "/dashboard/appointments" },
    { label: "الوصفات", icon: <ClipboardList size={20} />, href: "/dashboard/prescriptions" },
    { label: "عروضي", icon: <BadgePercent size={20} />, href: "/dashboard/offers" },
    { label: "المالية", icon: <Wallet size={20} />, href: "/dashboard/finance" },
    { label: "الإشعارات", icon: <Bell size={20} />, href: "/dashboard/notifications" },
    { label: "الإعدادات", icon: <Settings size={20} />, href: "/dashboard/settings" },
  ],
  LAB: [
    { label: "الرئيسية", icon: <LayoutDashboard size={20} />, href: "/dashboard" },
    { label: "المرضى", icon: <Users size={20} />, href: "/dashboard/patients" },
    { label: "الطلبات الواردة", icon: <Inbox size={20} />, href: "/dashboard/incoming" },
    { label: "العينات", icon: <FlaskConical size={20} />, href: "/dashboard/samples" },
    { label: "عروضي", icon: <BadgePercent size={20} />, href: "/dashboard/offers" },
    { label: "المالية", icon: <Wallet size={20} />, href: "/dashboard/finance" },
    { label: "الإشعارات", icon: <Bell size={20} />, href: "/dashboard/notifications" },
    { label: "الإعدادات", icon: <Settings size={20} />, href: "/dashboard/settings" },
  ],
  PHARMACY: [
    { label: "الرئيسية", icon: <LayoutDashboard size={20} />, href: "/dashboard" },
    { label: "المرضى", icon: <Users size={20} />, href: "/dashboard/patients" },
    { label: "الطلبات الواردة", icon: <Inbox size={20} />, href: "/dashboard/incoming" },
    { label: "الوصفات", icon: <Pill size={20} />, href: "/dashboard/prescriptions" },
    { label: "المنتجات", icon: <Package size={20} />, href: "/dashboard/products" },
    { label: "عروضي", icon: <BadgePercent size={20} />, href: "/dashboard/offers" },
    { label: "المالية", icon: <Wallet size={20} />, href: "/dashboard/finance" },
    { label: "الإشعارات", icon: <Bell size={20} />, href: "/dashboard/notifications" },
    { label: "الإعدادات", icon: <Settings size={20} />, href: "/dashboard/settings" },
  ],
  NURSE: [
    { label: "الرئيسية", icon: <LayoutDashboard size={20} />, href: "/dashboard" },
    // No «المرضى» — the owner's answer #32 removes the patient directory from
    // the nurse's and the driver's dashboards for privacy. The nurse still
    // sees the patient of each visit they accepted, on الزيارات.
    { label: "الزيارات", icon: <Stethoscope size={20} />, href: "/dashboard/visits" },
    { label: "المالية", icon: <Wallet size={20} />, href: "/dashboard/finance" },
    { label: "الإشعارات", icon: <Bell size={20} />, href: "/dashboard/notifications" },
    { label: "الإعدادات", icon: <Settings size={20} />, href: "/dashboard/settings" },
  ],
  DRIVER: [
    { label: "الرئيسية", icon: <LayoutDashboard size={20} />, href: "/dashboard" },
    { label: "الرحلات", icon: <Truck size={20} />, href: "/dashboard/trips" },
    { label: "المالية", icon: <Wallet size={20} />, href: "/dashboard/finance" },
    { label: "الإشعارات", icon: <Bell size={20} />, href: "/dashboard/notifications" },
    { label: "الإعدادات", icon: <Settings size={20} />, href: "/dashboard/settings" },
  ],
  RADIOLOGY: [
    { label: "الرئيسية", icon: <LayoutDashboard size={20} />, href: "/dashboard" },
    { label: "المرضى", icon: <Users size={20} />, href: "/dashboard/patients" },
    { label: "الطلبات الواردة", icon: <Inbox size={20} />, href: "/dashboard/incoming" },
    { label: "طلبات الأشعة", icon: <ScanLine size={20} />, href: "/dashboard/imaging" },
    { label: "عروضي", icon: <BadgePercent size={20} />, href: "/dashboard/offers" },
    { label: "المالية", icon: <Wallet size={20} />, href: "/dashboard/finance" },
    { label: "الإشعارات", icon: <Bell size={20} />, href: "/dashboard/notifications" },
    { label: "الإعدادات", icon: <Settings size={20} />, href: "/dashboard/settings" },
  ],
};

/**
 * الإحالات is offered only to partners who are actually in a complex.
 *
 * The item is not in `roleMenus` because membership is a property of the
 * PARTNER, not of the role: two doctors have the same role and only one of them
 * can refer. Adding it unconditionally would give most providers a link whose
 * destination explains that the link does not apply to them.
 */
const REFERRALS_ITEM = {
  label: "الإحالات",
  icon: <Share2 size={20} />,
  href: "/dashboard/referrals",
};

export function DashboardSidebar({
  role,
  entityName,
  collapsed,
  onToggle,
  open,
  onClose,
}: SidebarProps) {
  // The drawer always shows its labels, whatever was chosen on a wide screen.
  const isCollapsed = collapsed && !open;
  const pathname = usePathname();
  const { isComplexMember } = usePartnerMe();

  const menu = useMemo(() => {
    const base = roleMenus[role] || roleMenus.DOCTOR;
    // Membership alone is not enough. A DRIVER can be a complex member, and
    // every write on the referrals screen is ROLES.CLINICAL — so the link led
    // a courier to a screen whose four controls all 403. Referral is a
    // clinical act; the reads now match the writes.
    if (!isComplexMember || role === "DRIVER") return base;
    // Second from last, above الإعدادات — a working list, not a setting.
    const at = Math.max(base.length - 2, 1);
    return [...base.slice(0, at), REFERRALS_ITEM, ...base.slice(at)];
  }, [role, isComplexMember]);

  return (
    <>
    {open ? (
      <button
        type="button"
        aria-label="إغلاق القائمة"
        onClick={onClose}
        className="fixed inset-0 z-40 bg-black/40 lg:hidden"
      />
    ) : null}
    <aside
      className={`fixed inset-y-0 right-0 z-50 flex flex-col border-l border-border bg-card transition-all duration-300 lg:visible lg:z-40 lg:translate-x-0 ${
        open ? "visible translate-x-0" : "invisible translate-x-full"
      } ${isCollapsed ? "w-[68px]" : "w-72 lg:w-64"}`}
      dir="rtl"
    >
      {/* Logo + Toggle */}
      <div className="flex h-16 shrink-0 items-center justify-between border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className={`h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-lg font-bold text-primary-foreground ${isCollapsed ? "hidden" : "flex"}`}>
            و
          </div>
          {!isCollapsed && (
            <span className="min-w-0 leading-tight">
              <span className="block text-sm font-bold text-foreground">وريد</span>
              {/* The clinic's own name (req L9). */}
              <span className="block truncate text-[11px] text-muted-foreground">{entityName}</span>
            </span>
          )}
        </div>
        <button
          className="flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground lg:h-8 lg:w-8"
          onClick={open ? onClose : onToggle}
          aria-label={open ? "إغلاق القائمة" : isCollapsed ? "توسيع القائمة" : "طي القائمة"}
        >
          {open ? <X size={18} /> : isCollapsed ? <Menu size={18} /> : <PanelRightClose size={18} />}
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-3">
        {menu.map((item) => {
          // Every page is under /dashboard, so by prefix الرئيسية was lit on all.
          const isActive =
            pathname === item.href || (item.href !== "/dashboard" && pathname.startsWith(item.href + "/"));
          return (
            <Link
              key={item.href}
              href={item.href}
              title={isCollapsed ? item.label : undefined}
              className={`flex items-center gap-3 rounded-lg px-3 py-3 text-sm font-medium lg:py-2.5 transition-all duration-200 ${
                isActive
                  ? "bg-primary/10 font-semibold text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              <span className="flex-shrink-0">{item.icon}</span>
              {!isCollapsed && <span>{item.label}</span>}
            </Link>
          );
        })}
      </nav>
    </aside>
    </>
  );
}
