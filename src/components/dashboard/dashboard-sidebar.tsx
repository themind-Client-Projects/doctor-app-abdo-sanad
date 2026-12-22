"use client";

import { signOut } from "next-auth/react";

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
  X,
  LogOut,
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
import { USER_ROLE_LABELS, labelOf } from "@/lib/labels";

interface SidebarProps {
  role: string;
  userName: string;
  entityName: string;
  avatarUrl?: string;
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
  userName,
  entityName,
  avatarUrl,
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
      className={`fixed right-0 top-0 z-50 h-screen border-l border-border bg-card transition-all duration-300 lg:visible lg:z-40 lg:translate-x-0 ${
        open ? "visible translate-x-0" : "invisible translate-x-full"
      } ${isCollapsed ? "w-[68px]" : "w-64"}`}
      dir="rtl"
    >
      {/* Logo + Toggle */}
      <div className="flex h-16 items-center justify-between border-b border-border px-4">
        <div className="flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground font-bold text-lg">
            و
          </div>
          {!isCollapsed && (
            <span className="text-lg font-bold text-foreground">وريد</span>
          )}
        </div>
        <button
          className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
          onClick={open ? onClose : onToggle}
          aria-label={open ? "إغلاق القائمة" : isCollapsed ? "توسيع القائمة" : "طي القائمة"}
        >
          {isCollapsed ? <Menu size={18} /> : <X size={18} />}
        </button>
      </div>

      {/* Entity name (req L9) */}
      {!isCollapsed && (
        <div className="border-b border-border px-4 py-3">
          <p className="text-xs text-muted-foreground truncate">{entityName}</p>
        </div>
      )}

      {/* Navigation */}
      <nav className="flex flex-col gap-1 p-3 overflow-y-auto" style={{ maxHeight: "calc(100vh - 180px)" }}>
        {menu.map((item) => {
          // Every page is under /dashboard, so by prefix الرئيسية was lit on all.
          const isActive =
            pathname === item.href || (item.href !== "/dashboard" && pathname.startsWith(item.href + "/"));
          return (
            <Link
              key={item.href}
              href={item.href}
              title={isCollapsed ? item.label : undefined}
              className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-all duration-200 ${
                isActive
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              <span className="flex-shrink-0">{item.icon}</span>
              {!isCollapsed && <span>{item.label}</span>}
            </Link>
          );
        })}
      </nav>

      {/* User footer */}
      {!isCollapsed && (
        <div className="absolute bottom-0 left-0 right-0 border-t border-border p-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/10 text-primary text-sm font-bold">
                {avatarUrl ? (
                  <img src={avatarUrl} alt={userName} className="h-full w-full rounded-full object-cover" />
                ) : (
                  userName?.charAt(0) || "م"
                )}
              </div>
              <div className="flex flex-col">
                <span className="text-sm font-medium text-foreground truncate max-w-[120px]">{userName}</span>
                <span className="text-xs text-muted-foreground">{labelOf(USER_ROLE_LABELS, role)}</span>
              </div>
            </div>
            {/* Had no handler: no partner could end their session. On a shared
                clinic or lab workstation the next person inherited the previous
                user's access to patient data. */}
            <button
              type="button"
              onClick={() => void signOut({ callbackUrl: "/login" })}
              className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors"
              aria-label="تسجيل الخروج"
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      )}
    </aside>
    </>
  );
}
