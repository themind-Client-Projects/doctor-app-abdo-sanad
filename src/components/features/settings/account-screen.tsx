"use client";

import { UserCog } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { PageHeader } from "@/components/data/crud-kit";
import { LoadError } from "@/components/shared/load-error";
import { PasswordCard } from "@/components/features/settings/password-card";
import { USER_ROLE_LABELS, labelOf } from "@/lib/labels";
import { localPhone } from "@/lib/phone";

type Me = { user: { id: string; name: string | null; email: string | null; phone: string | null; role: string } | null };

/** «حسابي» — who is signed in, and their password. The owner's and the employee's. */
export function AccountScreen() {
  const { data, isLoading, error, refetch } = useDashboardData<Me>({ url: "/api/v1/me" });
  const user = data?.user;
  const rows: [string, string | null | undefined, boolean][] = [
    ["الاسم", user?.name, false],
    ["البريد الإلكتروني", user?.email, true],
    ["رقم الهاتف", user?.phone ? localPhone(user.phone) : null, true],
    ["الصلاحية", user ? labelOf(USER_ROLE_LABELS, user.role) : null, false],
  ];

  return (
    <div className="max-w-3xl space-y-5">
      <PageHeader title="حسابي" subtitle="بيانات دخولك وكلمة مرورك" icon={UserCog} />
      {error && !user ? (
        <LoadError message="تعذّر تحميل بيانات حسابك" onRetry={() => void refetch()} />
      ) : (
        <dl className="rounded-xl border border-border bg-card px-5 py-2">
          {rows.map(([label, value, ltr]) => (
            <div key={label} className="flex items-start justify-between gap-4 border-b border-border py-3 text-sm last:border-0">
              <dt className="shrink-0 text-muted-foreground">{label}</dt>
              <dd dir={ltr && value ? "ltr" : undefined} className="min-w-0 break-words text-end text-foreground">
                {isLoading ? <span className="inline-block h-4 w-32 animate-pulse rounded bg-muted" /> : (value ?? "—")}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {user ? <PasswordCard userId={user.id} /> : null}
    </div>
  );
}
