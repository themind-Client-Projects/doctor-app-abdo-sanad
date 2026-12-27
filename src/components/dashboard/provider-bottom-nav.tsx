"use client";

import {
  BadgePercent,
  Bell,
  CalendarDays,
  FileText,
  FlaskConical,
  Home,
  Inbox,
  Package,
  Pill,
  ScanLine,
  Share2,
  Stethoscope,
  Truck,
  Users,
  Wallet,
} from "lucide-react";
import { useIsMobile } from "@/components/ui/use-mobile";
import { StaffBottomNav, type NavLink, type QuickAction } from "@/components/shared/staff-bottom-nav";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { usePartnerMe } from "@/hooks/use-partner-me";
import type { UserRole } from "@/types/dashboard";

const HOME: NavLink = { label: "الرئيسية", href: "/dashboard", icon: Home };
const PATIENTS: NavLink = { label: "المرضى", href: "/dashboard/patients", icon: Users };
const INCOMING: NavLink = { label: "الواردة", href: "/dashboard/incoming", icon: Inbox };
const NOTICES: NavLink = { label: "الإشعارات", href: "/dashboard/notifications", icon: Bell };
const FINANCE: NavLink = { label: "المالية", href: "/dashboard/finance", icon: Wallet };

const REFER: QuickAction = { label: "إحالة مريض", href: "/dashboard/referrals?new=1", icon: Share2 };
const OFFER: QuickAction = { label: "عرض جديد", href: "/dashboard/offers?new=1", icon: BadgePercent };

type Bar = { links: readonly [NavLink, NavLink, NavLink]; centre: NavLink | readonly QuickAction[] };

const BARS: Partial<Record<UserRole, Bar>> = {
  DOCTOR: {
    links: [HOME, { label: "المواعيد", href: "/dashboard/appointments", icon: CalendarDays }, PATIENTS],
    centre: [{ label: "وصفة جديدة", href: "/dashboard/prescriptions?new=1", icon: FileText }, REFER, OFFER],
  },
  LAB: {
    links: [HOME, INCOMING, { label: "العينات", href: "/dashboard/samples", icon: FlaskConical }],
    centre: [{ label: "استلام عينة", href: "/dashboard/samples?new=1", icon: FlaskConical }, REFER, OFFER],
  },
  PHARMACY: {
    links: [HOME, INCOMING, { label: "الوصفات", href: "/dashboard/prescriptions", icon: Pill }],
    centre: [{ label: "منتج جديد", href: "/dashboard/products?new=1", icon: Package }, REFER, OFFER],
  },
  RADIOLOGY: {
    links: [HOME, INCOMING, { label: "الأشعة", href: "/dashboard/imaging", icon: ScanLine }],
    centre: [{ label: "حجز فحص", href: "/dashboard/imaging?new=1", icon: ScanLine }, REFER, OFFER],
  },
  // Their whole day is one screen, so it takes the raised button itself.
  NURSE: { links: [HOME, NOTICES, FINANCE], centre: { label: "زياراتي", href: "/dashboard/visits", icon: Stethoscope } },
  DRIVER: { links: [HOME, NOTICES, FINANCE], centre: { label: "رحلاتي", href: "/dashboard/trips", icon: Truck } },
};

export function ProviderBottomNav({ role, onMore, moreOpen }: { role: UserRole; onMore: () => void; moreOpen: boolean }) {
  const isMobile = useIsMobile();
  const { isComplexMember } = usePartnerMe();
  const inField = role === "NURSE" || role === "DRIVER";
  // What waits for an answer, on the button that leads to it. Asked for only
  // where the bar shows, at the address the screen itself reads.
  const jobs = useDashboardData<unknown[]>({
    url: "/api/field-work",
    params: { tab: "incoming" },
    refreshInterval: 60_000,
    enabled: isMobile && inField,
  });
  const incoming = useDashboardData<{ stage: string }[]>({
    url: "/api/incoming",
    params: { tab: "current" },
    refreshInterval: 60_000,
    enabled: isMobile && (role === "LAB" || role === "PHARMACY" || role === "RADIOLOGY"),
  });

  const bar = BARS[role];
  if (!bar) return null;

  const badge: Record<string, number | undefined> = {
    [INCOMING.href]: incoming.data?.filter((r) => r.stage === "new").length,
  };
  const [a, b, c] = bar.links;
  const counted = (link: NavLink) => ({ ...link, badge: badge[link.href] });
  return (
    <StaffBottomNav
      links={[counted(a), counted(b), counted(c)]}
      centre={
        "href" in bar.centre
          ? { ...bar.centre, badge: jobs.data?.length }
          : // Only a member of a complex can refer.
            bar.centre.filter((action) => action !== REFER || isComplexMember)
      }
      onMore={onMore}
      moreOpen={moreOpen}
    />
  );
}
