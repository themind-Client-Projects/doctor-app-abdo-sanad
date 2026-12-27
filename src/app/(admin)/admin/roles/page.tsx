"use client";

import Link from "next/link";
import { Check, Minus, ShieldCheck } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { PageHeader, Pill } from "@/components/data/crud-kit";
import { USER_ROLE_KEYS, USER_ROLE_LABELS } from "@/lib/labels";
import { formatNumber } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// الصلاحيات والأدوار (req L264)
//
// Roles are not a database table — they are the `UserRole` enum, and the access
// each one has is the `ROLES` groups in src/lib/api-auth.ts that guard every
// endpoint. So this screen shows the *real* matrix rather than an editable
// fiction: a permissions UI whose toggles do not change what the API enforces
// is worse than none, because it tells an administrator a lie they will act on.
//
// What IS changeable is which role a user holds, and that is on /admin/users,
// beside everything else about the account. This screen had its own copy of the
// role dialog, with its own rules to keep in step; it links there instead.
// ─────────────────────────────────────────────────────────────

/** Mirrors the `ROLES` groups in src/lib/api-auth.ts. */
const CAPABILITIES: { key: string; label: string; roles: readonly string[] }[] = [
  {
    key: "admin",
    label: "إدارة المنصة (الأسعار، العمولات، المستخدمون)",
    roles: ["SUPER_ADMIN"],
  },
  {
    key: "operations",
    label: "غرفة العمليات (الطلبات، الإسناد، الشركاء)",
    roles: ["SUPER_ADMIN", "OPERATIONS"],
  },
  {
    key: "clinical",
    label: "السجلات السريرية (التحاليل، الوصفات، الأشعة)",
    roles: ["SUPER_ADMIN", "OPERATIONS", "DOCTOR", "LAB", "PHARMACY", "NURSE", "RADIOLOGY"],
  },
  {
    key: "staff",
    label: "تطبيق الكادر (الطلبات المسندة، الحالة، الإشعارات)",
    roles: [
      "SUPER_ADMIN",
      "OPERATIONS",
      "DOCTOR",
      "LAB",
      "PHARMACY",
      "NURSE",
      "DRIVER",
      "RADIOLOGY",
    ],
  },
];

export default function RolesPage() {
  // Counted by the server over every account; the list itself is not needed.
  const { meta, isLoading, error, refetch } = useDashboardData<unknown[]>({
    url: "/api/users",
    params: { limit: "1", census: "true" },
  });
  const counts = (meta?.summary ?? {}) as Record<string, number>;

  return (
    <div className="space-y-5">
      <PageHeader
        title="الصلاحيات والأدوار"
        subtitle="ما يستطيعه كل دور، وعدد الحسابات فيه — اضغط الدور لترى أصحابه وتغيّره"
        icon={ShieldCheck}
      />

      {error ? (
        <p className="flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card p-4 text-sm text-destructive">
          تعذّر تحميل أعداد الحسابات
          <button type="button" onClick={() => void refetch()} className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent">
            إعادة المحاولة
          </button>
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {USER_ROLE_KEYS.map((role) => (
            <Link
              key={role}
              href={`/admin/users?role=${role}`}
              className="rounded-2xl border border-border bg-card p-3 transition-colors hover:border-primary/40"
            >
              <p className="truncate text-xs text-muted-foreground">{USER_ROLE_LABELS[role]}</p>
              {isLoading ? (
                <div className="mt-1 h-7 w-10 animate-pulse rounded bg-muted" />
              ) : (
                <p className="mt-1 text-xl font-bold tabular-nums text-foreground">{formatNumber(counts[role] ?? 0)}</p>
              )}
            </Link>
          ))}
        </div>
      )}

      <section className="rounded-2xl border border-border bg-card">
        <div className="border-b border-border p-4">
          <h2 className="text-sm font-semibold text-foreground">مصفوفة الصلاحيات</h2>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            هذه المصفوفة تعكس ما يفرضه الخادم فعلياً على كل نقطة وصول — للاطلاع فقط،
            وتغييرها يتم في إعداد النظام لا من الواجهة.
          </p>
        </div>
        <ul className="divide-y divide-border md:hidden">
          {CAPABILITIES.map((cap) => (
            <li key={cap.key} className="space-y-2 px-4 py-3">
              <p className="text-sm font-medium text-foreground">{cap.label}</p>
              <p className="flex flex-wrap gap-1.5">
                {USER_ROLE_KEYS.filter((role) => cap.roles.includes(role)).map((role) => (
                  <Pill key={role} tone="positive">
                    {USER_ROLE_LABELS[role]}
                  </Pill>
                ))}
              </p>
            </li>
          ))}
        </ul>
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-muted-foreground">
                <th scope="col" className="px-4 py-2.5 text-start font-medium">
                  الصلاحية
                </th>
                {USER_ROLE_KEYS.map((role) => (
                  <th key={role} scope="col" className="px-2 py-2.5 text-center font-medium">
                    {USER_ROLE_LABELS[role]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {CAPABILITIES.map((cap) => (
                <tr key={cap.key}>
                  <th scope="row" className="px-4 py-3 text-start font-normal text-foreground">
                    {cap.label}
                  </th>
                  {USER_ROLE_KEYS.map((role) => {
                    const allowed = cap.roles.includes(role);
                    return (
                      <td key={role} className="px-2 py-3 text-center">
                        {allowed ? (
                          <Check
                            size={16}
                            className="mx-auto text-emerald-600 dark:text-emerald-400"
                            aria-label="مسموح"
                          />
                        ) : (
                          <Minus
                            size={16}
                            className="mx-auto text-muted-foreground/40"
                            aria-label="غير مسموح"
                          />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
