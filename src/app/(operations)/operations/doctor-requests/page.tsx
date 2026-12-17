"use client";

import { useCallback, useMemo } from "react";
import { FileText } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { PageHeader } from "@/components/data/crud-kit";
import { formatDateTime } from "@/lib/format";
import {
  PRESCRIPTION_KIND_LABELS,
  RECIPIENT_TYPE,
  readBody,
  summaryOf,
  type PrescriptionKind,
} from "@/server/services/prescription-docs";

// ─────────────────────────────────────────────────────────────
// طلبات الأطباء للتوجيه — the call centre's half of owner's answers #23–#24.
//
// Two things arrive here, and nothing else does: a document the doctor sent
// with «توجيه عام عبر التطبيق», and a prescription whose patient asked the app
// to deliver it. A pharmacy, lab or radiology request is routed by naming the
// section — it then lands in that section's «الطلبات الواردة». A referral to a
// doctor or an «أخرى» request (a home nurse, a dressing, a Warid car — #31) has
// no section queue: the call centre arranges it by phone and marks it handled.
//
// "Nearest" is the call centre's judgement from the governorate and area on
// the row. Nothing here computes a distance (#31, and the no-maps scope).
// ─────────────────────────────────────────────────────────────

type Row = {
  id: string;
  kind: PrescriptionKind;
  medications: unknown;
  details: unknown;
  notes: string | null;
  sentAt: string | null;
  createdAt: string;
  patient: { name: string | null; phone: string | null } | null;
  doctor: { user: { name: string | null } } | null;
};

type Partner = { id: string; name: string; governorate?: { name: string } | null };

export default function DoctorRequestsPage() {
  const { data, isLoading, error, refetch } = useDashboardData<Row[]>({
    url: "/api/prescriptions",
    params: { awaiting: "routing", limit: "100" },
    refreshInterval: 30_000,
  });
  const refresh = useCallback(() => void refetch(), [refetch]);

  // One list per section type, loaded once for every row of that type.
  const pharmacies = useDashboardData<Partner[]>({ url: "/api/partners", params: { type: "PHARMACY", status: "ACTIVE", limit: "100" } });
  const labs = useDashboardData<Partner[]>({ url: "/api/partners", params: { type: "LAB", status: "ACTIVE", limit: "100" } });
  const centres = useDashboardData<Partner[]>({ url: "/api/partners", params: { type: "RADIOLOGY", status: "ACTIVE", limit: "100" } });
  const partnersFor = useMemo(
    () => ({ PHARMACY: pharmacies.data ?? [], LAB: labs.data ?? [], RADIOLOGY: centres.data ?? [] }),
    [pharmacies.data, labs.data, centres.data]
  );

  const { mutate: route, isPending } = useMutation(
    async (id: string, body: { recipientId: string } | { handled: true } | { createOrder: true }) =>
      apiFetch(`/api/prescriptions/${id}/route-to`, { method: "POST", body: JSON.stringify(body) }),
    {
      successMessage: "تم — الطلبات الميدانية تظهر الآن في متابعة الطلبات للإسناد",
      onSuccess: refresh,
    }
  );

  const columns: Column<Row>[] = useMemo(
    () => [
      {
        key: "patient",
        header: "المريض",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{r.patient?.name ?? "—"}</p>
            {r.patient?.phone ? (
              <a href={`tel:${r.patient.phone}`} className="text-xs text-primary hover:underline" dir="ltr">
                {r.patient.phone}
              </a>
            ) : null}
          </div>
        ),
        sortValue: (r) => r.patient?.name ?? "",
      },
      {
        key: "kind",
        header: "الطلب",
        render: (r) => (
          <div className="min-w-0">
            <p className="text-foreground">{PRESCRIPTION_KIND_LABELS[r.kind] ?? r.kind}</p>
            <p className="truncate text-xs text-muted-foreground">{summaryOf(readBody(r.kind, r.medications, r.details))}</p>
          </div>
        ),
      },
      {
        key: "doctor",
        header: "الطبيب",
        secondary: true,
        render: (r) => <span className="text-sm text-foreground">{r.doctor?.user.name ?? "—"}</span>,
      },
      {
        key: "sentAt",
        header: "الوقت",
        render: (r) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(r.sentAt ?? r.createdAt)}</span>
        ),
        sortValue: (r) => new Date(r.sentAt ?? r.createdAt).getTime(),
      },
    ],
    []
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="طلبات الأطباء للتوجيه"
        subtitle="ما أرسله الطبيب «توجيه عام عبر التطبيق»، وطلبات التوصيل من المرضى"
        icon={FileText}
      />
      <DataTable
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        searchable={(r) => `${r.patient?.name ?? ""} ${r.patient?.phone ?? ""} ${r.doctor?.user.name ?? ""}`}
        searchPlaceholder="بحث بالمريض أو الطبيب..."
        emptyMessage="لا طلبات بانتظار التوجيه"
        actions={(r) => {
          const type = RECIPIENT_TYPE[r.kind];
          // #31 — a field service the doctor asked for becomes an order the
          // call centre then assigns to the nearest nurse or driver.
          const service = r.kind === "OTHER" ? (r.details as { service?: string } | null)?.service : undefined;
          if (service) {
            return (
              <button
                type="button"
                disabled={isPending}
                onClick={() => void route(r.id, { createOrder: true })}
                className="whitespace-nowrap rounded-lg bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                تحويل إلى طلب خدمة
              </button>
            );
          }
          if (!type) {
            return (
              <button
                type="button"
                disabled={isPending}
                onClick={() => void route(r.id, { handled: true })}
                className="whitespace-nowrap rounded-lg bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
              >
                تمت المعالجة
              </button>
            );
          }
          const options = partnersFor[type];
          return (
            <select
              aria-label={`توجيه طلب ${r.patient?.name ?? ""}`}
              className="h-8 max-w-[12rem] rounded-lg border border-input bg-background px-2 text-xs text-foreground"
              value=""
              disabled={isPending || options.length === 0}
              onChange={(e) => {
                if (e.target.value) void route(r.id, { recipientId: e.target.value });
              }}
            >
              <option value="">{options.length === 0 ? "لا جهات متاحة" : "وجّه إلى…"}</option>
              {options.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.governorate?.name ? ` — ${p.governorate.name}` : ""}
                </option>
              ))}
            </select>
          );
        }}
      />
    </div>
  );
}
