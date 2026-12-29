"use client";

import { PhoneLink } from "@/components/features/clinical/patient-cell";
import { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { FolderOpen, HeartPulse, Users } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { MedicalRecordDrawer } from "@/components/features/clinical/medical-record-drawer";
import { PatientFileDrawer } from "@/components/features/clinical/patient-file-drawer";
import { useRole } from "@/hooks/use-role";
import { DataTable, type Column } from "@/components/data/data-table";
import { PageHeader } from "@/components/data/crud-kit";
import { formatDate, formatNumber } from "@/lib/format";
import { PATIENT_VISIT_LABELS } from "@/lib/labels";

// ─────────────────────────────────────────────────────────────
// مرضاي — derived, because nothing stores "my patients".
//
// The page read `lastVisit`, `nextAppointment` and `totalVisits` off a
// `Patient` row. There is no such model, and `/api/dashboard/patients` did not
// exist either, so the screen was a permanent skeleton reading three fields
// that could never arrive. The endpoint now derives them from the caller's own
// appointments, orders, referrals and prescriptions.
//
// Now shared by five roles, so the appointment half is gated. Only a doctor
// holds appointments; for a lab or a pharmacy `nextAppointment` is null on
// every row, which would render a column of dashes and — worse — a
// "لديه موعد قادم" filter that always returns nothing. A control that can only
// ever say "no results" is a control that lies.
// ─────────────────────────────────────────────────────────────

type Patient = {
  id: string;
  name: string | null;
  phone: string | null;
  address: string | null;
  lastVisit: string | null;
  lastOrderAt: string | null;
  nextAppointment: string | null;
  totalVisits: number;
  status: "scheduled" | "past" | "new";
};

/** Where this role's patients actually come from — said accurately, per role. */
const SUBTITLES: Record<string, string> = {
  DOCTOR: "المرضى الذين خدمتهم فعلاً — من مواعيدك وطلباتك ووصفاتك",
  PHARMACY: "المرضى الذين خدمتهم فعلاً — من طلباتك ووصفاتك والإحالات إليك",
  LAB: "المرضى الذين خدمتهم فعلاً — من طلباتك والإحالات إليك",
  RADIOLOGY: "المرضى الذين خدمتهم فعلاً — من طلباتك والإحالات إليك",
  NURSE: "المرضى الذين خدمتهم فعلاً — من طلباتك والإحالات إليك",
};

// `useSearchParams` suspends, and this page is the header search's landing
// spot, so the boundary is required rather than defensive.
export default function PatientsPage() {
  return (
    <Suspense fallback={null}>
      <PatientsTable />
    </Suspense>
  );
}

function PatientsTable() {
  const { role, isLoading: isRoleLoading } = useRole();
  const initialQuery = useSearchParams().get("q") ?? "";
  const { data, isLoading, error, refetch } = useDashboardData<Patient[]>({
    url: "/api/dashboard/patients",
  });

  // Appointments belong to a DoctorProfile. Platform roles read across every
  // provider, so they keep the column too.
  //
  // `isRoleLoading` keeps the column while the session resolves: `role` is null
  // on the first paint, so without it a doctor watches the الموعد القادم column
  // and its filter option appear a moment after the table does.
  const hasAppointments =
    isRoleLoading || role === "DOCTOR" || role === "SUPER_ADMIN" || role === "OPERATIONS";

  // الملف الطبي المختصر — offered only to the roles PUT actually accepts
  // (RECORD_WRITE_ROLES in the endpoint). A LAB or PHARMACY opening it would
  // get a 403, and the endpoint's own comment explains why they are excluded:
  // a dispensing pharmacy must not be able to rewrite a patient's allergies.
  const canEditRecord = role === "DOCTOR" || role === "NURSE" || role === "SUPER_ADMIN";
  const [recordFor, setRecordFor] = useState<Patient | null>(null);
  // «ملف المريض» — the seventh column the owner asked for. Open to every
  // clinical role: the endpoint decides which sections each one is sent, so a
  // pharmacy opening it sees prescriptions and no lab results.
  const [fileFor, setFileFor] = useState<Patient | null>(null);

  const columns: Column<Patient>[] = useMemo(
    () => [
      {
        key: "name",
        header: "المريض",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{r.name ?? "بلا اسم"}</p>
            {r.phone ? (
              <PhoneLink phone={r.phone} />
            ) : (
              <span className="text-xs text-muted-foreground">لا يوجد رقم</span>
            )}
          </div>
        ),
        sortValue: (r) => r.name ?? "",
      },
      {
        key: "address",
        header: "العنوان",
        render: (r) => (
          <span className="block text-xs text-muted-foreground md:max-w-[220px] md:truncate">
            {r.address ?? "—"}
          </span>
        ),
        sortValue: (r) => r.address ?? "",
      },
      {
        key: "totalVisits",
        header: "عدد الزيارات",
        align: "end",
        render: (r) => formatNumber(r.totalVisits),
        sortValue: (r) => r.totalVisits,
      },
      {
        key: "lastVisit",
        header: "آخر زيارة",
        render: (r) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {/* Only a COMPLETED visit counts as one — an order still in flight
                is not a visit that happened. */}
            {r.lastVisit ? formatDate(r.lastVisit) : "لا زيارة مكتملة"}
          </span>
        ),
        sortValue: (r) => (r.lastVisit ? new Date(r.lastVisit).getTime() : 0),
      },
      hasAppointments
        ? {
            key: "nextAppointment",
            header: "الموعد القادم",
            render: (r: Patient) => (
              <span className="whitespace-nowrap text-xs text-muted-foreground">
                {r.nextAppointment ? formatDate(r.nextAppointment) : "—"}
              </span>
            ),
            sortValue: (r: Patient) =>
              r.nextAppointment ? new Date(r.nextAppointment).getTime() : 0,
          }
        : {
            // A lab, a pharmacy or a radiology centre holds no appointments, so
            // this column was a dash on every row for them. The date of the last
            // request is a figure they actually have.
            key: "lastOrderAt",
            header: "تاريخ آخر طلب",
            render: (r: Patient) => (
              <span className="whitespace-nowrap text-xs text-muted-foreground">
                {r.lastOrderAt ? formatDate(r.lastOrderAt) : "—"}
              </span>
            ),
            sortValue: (r: Patient) =>
              r.lastOrderAt ? new Date(r.lastOrderAt).getTime() : 0,
          },
      {
        key: "file",
        header: "ملف المريض",
        phone: "hide",
        render: (r) => (
          <button
            type="button"
            onClick={() => setFileFor(r)}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-muted px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/70"
          >
            <FolderOpen size={12} aria-hidden />
            فتح
          </button>
        ),
      },
    ],
    [hasAppointments]
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="مرضاي"
        subtitle={
          (role && SUBTITLES[role]) ?? "المرضى الذين خدمتهم فعلاً"
        }
        icon={Users}
      />

      <DataTable
        // A second search from the header, with this page already open.
        key={initialQuery}
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        searchable={(r) => `${r.name ?? ""} ${r.phone ?? ""} ${r.address ?? ""}`}
        searchPlaceholder="بحث بالاسم أو الهاتف أو العنوان..."
        initialQuery={initialQuery}
        filters={[
          {
            key: "status",
            label: "كل المرضى",
            options: [
              // Offered only where it can match: `status: "scheduled"` is set
              // from `nextAppointment`, which is null for every non-doctor row.
              ...(hasAppointments ? [{ value: "scheduled", label: PATIENT_VISIT_LABELS.scheduled }] : []),
              { value: "past", label: PATIENT_VISIT_LABELS.past },
              { value: "new", label: PATIENT_VISIT_LABELS.new },
            ],
            match: (r, v) => r.status === v,
          },
        ]}
        emptyMessage="لا مرضى بعد"
        phoneActions={(r) => (
          <button
            type="button"
            onClick={() => setFileFor(r)}
            className="rounded-lg border border-border px-2.5 font-medium text-foreground"
          >
            <FolderOpen size={15} aria-hidden />
            ملف المريض
          </button>
        )}
        actions={
          canEditRecord
            ? (r) => (
                <button
                  type="button"
                  onClick={() => setRecordFor(r)}
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20"
                >
                  <HeartPulse size={12} aria-hidden />
                  الملف الطبي
                </button>
              )
            : undefined
        }
      />

      <MedicalRecordDrawer
        patientId={recordFor?.id ?? null}
        patientName={recordFor?.name ?? "المريض"}
        onClose={() => setRecordFor(null)}
      />

      <PatientFileDrawer
        patientId={fileFor?.id ?? null}
        patientName={fileFor?.name ?? "المريض"}
        onClose={() => setFileFor(null)}
      />
    </div>
  );
}
