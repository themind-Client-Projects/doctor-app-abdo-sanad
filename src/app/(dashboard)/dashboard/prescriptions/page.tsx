"use client";

import { useCallback, useMemo, useState } from "react";
import { Pill as PillIcon } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useStageMutation } from "@/hooks/use-stage-mutation";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { useRole } from "@/hooks/use-role";
import { DoctorDocuments } from "@/components/features/prescriptions/doctor-documents";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader } from "@/components/data/crud-kit";
import { SearchableSelect } from "@/components/data/searchable-select";
import {
  BLANK_MEDICATION,
  MedicationList,
  MedicationRows,
  medicationsComplete,
  normalizeMedications,
  readMedications,
  type Medication,
} from "@/components/features/clinical/medication-rows";
import { PipelineStrip, StagePill } from "@/components/data/status-pipeline";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { NextStageButton } from "@/components/features/clinical/next-stage-button";
import { PhoneLink } from "@/components/features/clinical/patient-cell";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useWorklist } from "@/hooks/use-worklist";
import { alreadyDelivered } from "@/lib/medicine-delivery";
import { PRESCRIPTION_CANCELLED, PRESCRIPTION_STAGES, paperLapsed, type NextRung } from "@/lib/clinical-stages";
import { formatDateTime, formatNumber } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// الوصفات — one screen, two jobs, because two roles link to this URL.
//
//   • الصيدلية dispenses. It had a ladder and a COUNT of drugs — the one screen
//     whose whole purpose is handing over the right medicine could not see
//     which medicine it was, and had nowhere to record who dispensed it. The
//     server has taken `pharmacistName` all along and stamps `dispensedAt`
//     from the status itself.
//
//   • الطبيب writes — five kinds of document from one form (owner's answers
//     #17–#25). That half is its own component, `DoctorDocuments`, because it
//     shares nothing with the dispensing queue but the URL.
// ─────────────────────────────────────────────────────────────

const ALL_STAGES = [...PRESCRIPTION_STAGES, PRESCRIPTION_CANCELLED];
const EMPTY = { status: "", q: "" };

type Prescription = {
  id: string;
  status: string;
  notes: string | null;
  medications: unknown;
  createdAt: string;
  expiresAt: string | null;
  pharmacistName: string | null;
  dispensedAt: string | null;
  patientId: string;
  patient: { id: string; name: string | null; phone: string | null } | null;
  order: { orderNumber: string; status: string; serviceType: string; patientName: string; patientPhone: string } | null;
  wantsDelivery: boolean;
  next: NextRung;
};

/** The order's details beat the account's — they are what was given at booking. */
function patientOf(p: Prescription): { name: string; phone: string | null } {
  if (p.order) return { name: p.order.patientName, phone: p.order.patientPhone };
  if (p.patient?.name) return { name: p.patient.name, phone: p.patient.phone };
  return { name: "مريض غير متاح", phone: null };
}

/** Still to be dispensed, and too old for it. One handed over in time is not,
 *  nor one the driver brought: only its record is missing. */
const isExpired = (p: Prescription) =>
  ["new", "preparing", "ready"].includes(p.status) &&
  !alreadyDelivered(p.order) &&
  paperLapsed({ expiresAt: p.expiresAt, pharmacy: true, received: p.status !== "new" });

export default function PrescriptionsPage() {
  const { role, isLoading } = useRole();
  if (isLoading) return null;
  return role === "DOCTOR" ? <DoctorDocuments /> : <PrescriptionsScreen />;
}

/** The pharmacy's dispensing queue. */
function PrescriptionsScreen() {

  const filters = useServerFilters(EMPTY);
  const { data, isLoading, error, refetch, counts, summary, isPartial } = useWorklist<Prescription>({
    url: "/api/prescriptions",
    params: filters.params,
    refreshInterval: 30_000,
  });

  const [viewing, setViewing] = useState<Prescription | null>(null);
  const [dispensing, setDispensing] = useState<Prescription | null>(null);

  const refresh = useCallback(() => void refetch(), [refetch]);
  const { setStage: advance, isPending } = useStageMutation("/api/prescriptions", refresh);

  const columns: Column<Prescription>[] = useMemo(
    () => [
      {
        key: "prescription",
        header: "الوصفة",
        phone: "line",
        render: (r) => (
          <div className="min-w-0">
            <span className="font-mono text-sm font-medium text-primary" dir="ltr">
              #{r.id.slice(-8)}
            </span>
            {isExpired(r) ? (
              <p className="text-xs font-medium text-destructive">منتهية الصلاحية</p>
            ) : null}
          </div>
        ),
        sortValue: (r) => r.id,
      },
      {
        key: "patient",
        header: "المريض",
        phone: "title",
        render: (r) => {
          const p = patientOf(r);
          return (
            <div className="min-w-0">
              <p className="truncate font-medium text-foreground">{p.name}</p>
              <PhoneLink phone={p.phone} />
              {r.wantsDelivery ? <p className="text-xs font-medium text-primary">طلب المريض التوصيل</p> : null}
            </div>
          );
        },
        sortValue: (r) => patientOf(r).name,
      },
      {
        key: "medications",
        header: "الأدوية",
        align: "end",
        render: (r) => formatNumber(readMedications(r.medications).length),
        sortValue: (r) => readMedications(r.medications).length,
      },
      {
        key: "status",
        header: "المرحلة",
        phone: "badge",
        render: (r) => <StagePill stages={ALL_STAGES} value={r.status} />,
      },
      {
        key: "createdAt",
        header: "التاريخ",
        render: (r) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {formatDateTime(r.createdAt)}
          </span>
        ),
        sortValue: (r) => new Date(r.createdAt).getTime(),
      },
    ],
    []
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="الوصفات"
        subtitle="وصفات صيدليتك — من الاستلام حتى التوصيل"
        icon={PillIcon}
      />

      <PipelineStrip
        stages={PRESCRIPTION_STAGES}
        counts={counts}
        active={filters.values.status || null}
        onSelect={(key) => filters.set("status", key ?? "")}
        isLoading={!summary && !error}
        error={summary ? null : error}
      />

      <ServerFilterBar
        idPrefix="rx"
        search={{ placeholder: "بحث بالمريض أو الهاتف أو الطبيب..." }}
        values={filters.values}
        onChange={(key, value) => filters.set(key as keyof typeof EMPTY, value)}
        isActive={filters.isActive}
        onReset={filters.reset}
      />

      <DataTable
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        isPartial={isPartial}
        emptyMessage={filters.isActive ? "لا نتائج مطابقة" : "لا وصفات بعد"}
        actions={(r) => (
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setViewing(r)}
              className="whitespace-nowrap rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
            >
              الأدوية
            </button>
            {r.status === "ready" && !r.next?.blocked ? (
              // Handing the medicine over is not just the next rung: it records
              // WHO dispensed it. The generic advance would set the status and
              // leave the pharmacist unnamed.
              <button
                type="button"
                onClick={() => setDispensing(r)}
                className="whitespace-nowrap rounded-lg bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20 max-md:bg-primary max-md:text-primary-foreground"
              >
                تم الصرف
              </button>
            ) : r.status === "cancelled" ? (
              <span className="whitespace-nowrap text-xs text-muted-foreground">ألغاها الطبيب</span>
            ) : (
              <NextStageButton
                next={r.next}
                onAdvance={(key) => void advance(r.id, key)}
                disabled={isPending}
                label={`وصفة ${patientOf(r).name}`}
                danger={r.next?.key === "returned"}
                confirm={
                  r.next?.key === "returned"
                    ? "يُسجَّل أن الأدوية أُعيدت إليك ويصل المريض إشعار. لا يمكن التراجع."
                    : undefined
                }
              />
            )}
          </div>
        )}
      />

      <ViewDialog prescription={viewing} onClose={() => setViewing(null)} />

      {dispensing ? (
        <DispenseDialog
          prescription={dispensing}
          onClose={() => setDispensing(null)}
          onDone={() => {
            setDispensing(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/* -------------------------------- الأدوية --------------------------------- */

function ViewDialog({
  prescription,
  onClose,
}: {
  prescription: Prescription | null;
  onClose: () => void;
}) {
  if (!prescription) return null;
  const patient = patientOf(prescription);

  return (
    <FormDialog
      open
      readOnly
      title={`وصفة #${prescription.id.slice(-8)}`}
      description={patient.name}
      onClose={onClose}
      onSubmit={onClose}
    >
      {isExpired(prescription) ? (
        <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          انتهت صلاحية هذه الوصفة — لا يمكن صرفها، يلزم إصدار وصفة جديدة. ارفضها من «الطلبات الواردة».
        </p>
      ) : null}

      <MedicationList value={readMedications(prescription.medications)} />

      {prescription.notes ? (
        <div>
          <p className="mb-1 text-[13px] font-semibold text-foreground">ملاحظات الطبيب</p>
          <p className="rounded-xl border border-border p-3 text-sm text-muted-foreground">
            {prescription.notes}
          </p>
        </div>
      ) : null}

      {prescription.dispensedAt ? (
        <p className="text-xs text-muted-foreground">
          صُرفت في {formatDateTime(prescription.dispensedAt)}
          {prescription.pharmacistName ? ` — ${prescription.pharmacistName}` : ""}
        </p>
      ) : null}
    </FormDialog>
  );
}

/* ------------------------------- تم الصرف --------------------------------- */

/**
 * "تم صرف الأدوية" on the printed form is a box somebody signs, so the record
 * has to carry a name. `dispensedAt` and `dispensedById` are stamped by the
 * server from this status change — never sent from here.
 */
function DispenseDialog({
  prescription,
  onClose,
  onDone,
}: {
  prescription: Prescription;
  onClose: () => void;
  onDone: () => void;
}) {
  const [pharmacistName, setPharmacistName] = useState(prescription.pharmacistName ?? "");

  const { mutate: dispense, isPending } = useMutation(
    async () =>
      apiFetch(`/api/prescriptions/${prescription.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "delivered", pharmacistName: pharmacistName.trim() }),
      }),
    { successMessage: "تم تسجيل الصرف", onSuccess: onDone }
  );

  const expired = isExpired(prescription);

  return (
    <FormDialog
      open
      title="تسجيل الصرف"
      description={patientOf(prescription).name}
      onClose={onClose}
      onSubmit={() => void dispense()}
      isPending={isPending}
      submitDisabled={expired || pharmacistName.trim().length < 2}
      submitLabel="تأكيد الصرف"
    >
      {expired ? (
        <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          انتهت صلاحية الوصفة — الصرف مرفوض، يلزم إصدار وصفة جديدة.
        </p>
      ) : null}

      <MedicationList value={readMedications(prescription.medications)} />

      <Field label="اسم الصيدلي" htmlFor="rx-pharmacist" hint="يُسجَّل على الوصفة">
        <input
          id="rx-pharmacist"
          className={fieldClass}
          value={pharmacistName}
          onChange={(e) => setPharmacistName(e.target.value)}
          maxLength={120}
          placeholder="الاسم الكامل"
        />
      </Field>
    </FormDialog>
  );
}
