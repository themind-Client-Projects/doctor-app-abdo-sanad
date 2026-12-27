"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import { SessionProvider } from "next-auth/react";
import type { UserRole } from "@/types/dashboard";
import { DashboardSidebar } from "@/components/dashboard/dashboard-sidebar";
import { DashboardHeader } from "@/components/dashboard/dashboard-header";
import { ProviderBottomNav } from "@/components/dashboard/provider-bottom-nav";
import { usePartnerMe } from "@/hooks/use-partner-me";
import { useRole } from "@/hooks/use-role";

// What the chrome says until the partner's own name has loaded, and for a
// platform role, which has none.
const ENTITY_NAMES: Record<UserRole, string> = {
  DOCTOR: "عيادة طبية",
  LAB: "مختبر طبي",
  PHARMACY: "صيدلية",
  NURSE: "خدمات تمريض",
  DRIVER: "خدمات توصيل",
  RADIOLOGY: "مركز أشعة",
  SUPER_ADMIN: "إدارة وريد",
  OPERATIONS: "عمليات وريد",
  PATIENT: "وريد",
};

/**
 * Where the header's search box sends a query, per role.
 *
 * The nurse and the driver search their own jobs. She was sent to the patient
 * directory, which is closed to her (#32), so every search ended on «ليس لديك
 * صلاحية»; he had no box at all.
 */
const PATIENTS = { href: "/dashboard/patients", placeholder: "ابحث في مرضاك..." };
const SEARCH: Partial<Record<UserRole, { href: string; placeholder: string }>> = {
  DOCTOR: PATIENTS,
  LAB: PATIENTS,
  PHARMACY: PATIENTS,
  RADIOLOGY: PATIENTS,
  NURSE: { href: "/dashboard/visits", placeholder: "ابحث في زياراتك..." },
  DRIVER: { href: "/dashboard/trips", placeholder: "ابحث في رحلاتك..." },
};

function DashboardShell({ children }: { children: React.ReactNode }) {
  const { role, userName, isLoading } = useRole();

  const { partner } = usePartnerMe();
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  // The page the drawer was opened on: moving to another closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);

  const entityName = partner?.name ?? (role ? ENTITY_NAMES[role] : "وريد");

  // No resolved role means the session is missing or expired. Middleware will
  // redirect, but the shell must not render staff chrome in the meantime.
  if (isLoading || !role) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center" dir="rtl">
        <div className="flex flex-col items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary text-primary-foreground font-bold text-2xl animate-pulse">
            و
          </div>
          <p className="text-sm text-muted-foreground">جاري التحميل...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="staff min-h-screen bg-muted/30 md:bg-background" dir="rtl">
      <DashboardSidebar
        role={role}
        entityName={entityName}
        collapsed={collapsed}
        onToggle={() => setCollapsed((v) => !v)}
        open={openOn === pathname}
        onClose={() => setOpenOn(null)}
      />
      {/* Offset by the menu's width where it stands beside the page. On a phone
          it is a drawer: a fixed 256px left 134px of a 390px screen. */}
      <div
        className={`flex min-h-screen min-w-0 flex-col transition-[margin] duration-300 ${collapsed ? "lg:mr-[68px]" : "lg:mr-64"}`}
      >
        <DashboardHeader
          entityName={entityName}
          search={SEARCH[role]}
          onMenu={() => setOpenOn(pathname)}
        />
        {/* Clear of the bottom bar on a phone. */}
        <main className="min-w-0 flex-1 p-4 pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] sm:p-6 md:pb-6">
          {children}
        </main>
      </div>
      <ProviderBottomNav role={role} onMore={() => setOpenOn(pathname)} moreOpen={openOn === pathname} />
    </div>
  );
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <SessionProvider>
      <DashboardShell>{children}</DashboardShell>
    </SessionProvider>
  );
}
