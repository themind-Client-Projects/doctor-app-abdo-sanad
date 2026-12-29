"use client";

import { useCallback, useMemo, useState } from "react";
import { Pill as PillIcon } from "lucide-react";
import { useAllRows } from "@/hooks/use-all-rows";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useStageMutation } from "@/hooks/use-stage-mutation";
import { useWorklist } from "@/hooks/use-worklist";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill } from "@/components/data/crud-kit";
import { SearchableSelect } from "@/components/data/searchable-select";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { PipelineStrip, StagePill } from "@/components/data/status-pipeline";
import { NextStageButton } from "@/components/features/clinical/next-stage-button";
import { PatientCell } from "@/components/features/clinical/patient-cell";
import { DeliveryOrderDialog, needsDeliveryOrder } from "@/components/features/prescriptions/delivery-order-dialog";
import { readMedications } from "@/components/features/clinical/medication-rows";
import { PRESCRIPTION_CANCELLED, PRESCRIPTION_STAGES, paperLapsed, type NextRung } from "@/lib/clinical-stages";
import { formatDateTime } from "@/lib/format";
import { alreadyDelivered } from "@/lib/medicine-delivery";

// ─────────────────────────────────────────────────────────────
// الصيدليات (req L474-477) — 5 مراحل
//
// Choosing the pharmacy goes through `/route-to`, the same act as in «طلبات
// الأطباء»: written straight onto the prescription, it left the request waiting
// in that queue and told neither the pharmacy nor the patient.
// ─────────────────────────────────────────────────────────────

type Prescription = {
  id: string;
  pharmacyId: string | null;
  routeVia: string | null;
  medications: unknown;
  status: string;
  createdAt: string;
  sentAt: string | null;
  expiresAt: string | null;
  wantsDelivery: boolean;
  order: { orderNumber: string; status: string; serviceType: string; patientName: string; patientPhone: string } | null;
  patient: { id: string; name: string | null; phone: string | null } | null;
  doctor: { user: { name: string | null } } | null;
  recipient: { id: string; name: string | null } | null;
  next: NextRung;
};

type Pharmacy = { id: string; name: string; governorate?: { name: string } | null };

const EMPTY = { status: "", held: "", q: "" };
const ALL_STAGES = [...PRESCRIPTION_STAGES, PRESCRIPTION_CANCELLED];

/** The contact given at booking beats the account's. */
const patientOf = (r: Prescription) =>
  r.order ? { id: r.patient?.id, name: r.order.patientName, phone: r.order.patientPhone } : r.patient;

/** The driver handed it over; the pharmacy has yet to record who dispensed it. */
const isDelivered = (r: Prescription) =>
  ["new", "preparing", "ready"].includes(r.status) && alreadyDelivered(r.order);

/** Too old to dispense, and not dispensed: no pharmacy could fill it. */
const isLapsed = (r: Prescription) =>
  ["new", "preparing", "ready"].includes(r.status) &&
  !isDelivered(r) &&
  paperLapsed({ expiresAt: r.expiresAt, pharmacy: true, received: r.status !== "new" });

/** The call centre places it only when the doctor or the patient left it to them,
 *  and while a pharmacy could still fill it. */
const isOurs = (r: Prescription) =>
  r.status === "new" &&
  (r.routeVia === "CALL_CENTRE" || r.routeVia === null) &&
  !isDelivered(r) &&
  !isLapsed(r);

export default function PharmacyPage() {
  const filters = useServerFilters(EMPTY);
  const { data, isLoading, error, refetch, counts, summary, isPartial } = useWorklist<Prescription>({
    url: "/api/prescriptions",
    // Medicines only: the doctor's form also writes lab, radiology and other
    // requests into this table (#20), and those are not a pharmacy's to fill.
    params: { ...filters.params, kind: "PHARMACY" },
    refreshInterval: 30_000,
  });
  const [assigning, setAssigning] = useState<Prescription | null>(null);
  const [dispensing, setDispensing] = useState<Prescription | null>(null);
  const [delivering, setDelivering] = useState<Prescription | null>(null);

  const refresh = useCallback(() => void refetch(), [refetch]);
  const { setStage: advance, isPending } = useStageMutation("/api/prescriptions", refresh);

  const columns: Column<Prescription>[] = useMemo(
    () => [
      {
        key: "patient",
        header: "المريض",
        render: (r) => <PatientCell patient={patientOf(r)} order={r.order} doctorName={r.doctor?.user.name} showFile />,
        sortValue: (r) => patientOf(r)?.name ?? "",
      },
      {
        key: "medications",
        header: "الأدوية",
        render: (r) => (
          <div className="min-w-0">
            <p className="line-clamp-2 text-sm text-foreground">
              {readMedications(r.medications).map((m) => m.name).join("، ") || "—"}
            </p>
            <a
              href={`/prescriptions/${r.id}/print`}
              target="_blank"
              rel="noopener"
              className="text-xs text-primary hover:underline max-md:inline-block max-md:py-1.5 max-md:text-[13px]"
            >
              عرض الوصفة
            </a>
          </div>
        ),
      },
      {
        key: "pharmacy",
        header: "الصيدلية",
        render: (r) => (
          <div className="space-y-1">
            {r.pharmacyId ? (
              <p className="text-xs text-foreground">{r.recipient?.name ?? "صيدلية غير متاحة"}</p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {r.routeVia === "PATIENT" ? "بانتظار اختيار المريض" : "لم تُسند لصيدلية"}
              </p>
            )}
            {isDelivered(r) ? (
              <p className="text-xs text-muted-foreground">سلّم السائق الدواء — بقي تسجيل الصرف</p>
            ) : r.wantsDelivery ? (
              <Pill tone="info">طلب توصيل</Pill>
            ) : null}
            {isLapsed(r) ? <p className="text-xs font-medium text-destructive">منتهية الصلاحية</p> : null}
          </div>
        ),
        sortValue: (r) => r.recipient?.name ?? "",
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
        title="الصيدليات"
        subtitle="5 مراحل — استلام ثم تجهيز ثم جاهزة ثم توصيل، والمرتجعات"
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
        search={{ placeholder: "بحث بالمريض أو الهاتف أو الطبيب أو الصيدلية..." }}
        selects={[
          {
            key: "held",
            label: "الإسناد",
            placeholder: "كل الوصفات",
            options: [
              { value: "none", label: "غير مسندة" },
              { value: "yes", label: "لدى صيدلية" },
            ],
          },
          {
            key: "status",
            label: "المرحلة",
            placeholder: "كل المراحل",
            options: ALL_STAGES.map((s) => ({ value: s.key, label: s.label })),
          },
        ]}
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
        emptyMessage={filters.isActive ? "لا نتائج مطابقة" : "لا توجد وصفات"}
        actions={(r) => {
          if (r.status === "cancelled") return <span className="text-xs text-muted-foreground">ألغاها الطبيب</span>;
          return (
            <div className="flex items-center justify-end gap-1.5">
              {isOurs(r) ? (
                <button
                  type="button"
                  onClick={() => setAssigning(r)}
                  className="whitespace-nowrap rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                >
                  {r.pharmacyId ? "تغيير الصيدلية" : "إسناد لصيدلية"}
                </button>
              ) : null}
              {needsDeliveryOrder(r) ? (
                <button
                  type="button"
                  onClick={() => setDelivering(r)}
                  className="whitespace-nowrap rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                >
                  إنشاء طلب توصيل
                </button>
              ) : null}
              {r.pharmacyId ? (
                r.next?.key === "delivered" && !r.next.blocked ? (
                  <button
                    type="button"
                    onClick={() => setDispensing(r)}
                    className="whitespace-nowrap rounded-lg bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20"
                  >
                    {r.next.label}
                  </button>
                ) : (
                  <NextStageButton
                    next={r.next}
                    onAdvance={(key) => void advance(r.id, key)}
                    disabled={isPending}
                    label={`وصفة ${patientOf(r)?.name ?? ""}`}
                    danger={r.next?.key === "returned"}
                    confirm={
                      r.next?.key === "returned"
                        ? "يُسجَّل أن الأدوية أُعيدت إلى الصيدلية ويصل المريض إشعار. لا يمكن التراجع."
                        : undefined
                    }
                  />
                )
              ) : null}
            </div>
          );
        }}
      />

      {assigning ? (
        <AssignDialog
          key={assigning.id}
          prescription={assigning}
          onClose={() => setAssigning(null)}
          onDone={() => {
            setAssigning(null);
            refresh();
          }}
        />
      ) : null}
      {delivering ? (
        <DeliveryOrderDialog
          key={delivering.id}
          prescription={delivering}
          onClose={() => setDelivering(null)}
          onDone={() => {
            setDelivering(null);
            refresh();
          }}
        />
      ) : null}
      {dispensing ? (
        <DeliverDialog
          key={dispensing.id}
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

type DialogProps = { prescription: Prescription; onClose: () => void; onDone: () => void };

function AssignDialog({ prescription, onClose, onDone }: DialogProps) {
  const [pharmacyId, setPharmacyId] = useState("");
  const { data: pharmacies, isLoading, error } = useAllRows<Pharmacy>({
    url: "/api/partners",
    params: { type: "PHARMACY", status: "ACTIVE" },
  });
  const { mutate: assign, isPending } = useMutation(
    async () =>
      apiFetch(`/api/prescriptions/${prescription.id}/route-to`, {
        method: "POST",
        body: JSON.stringify({ recipientId: pharmacyId }),
      }),
    { successMessage: "وُجّهت الوصفة إلى الصيدلية", onSuccess: onDone }
  );
  return (
    <FormDialog
      open
      title={prescription.pharmacyId ? "تغيير الصيدلية" : "إسناد الوصفة إلى صيدلية"}
      description={patientOf(prescription)?.name ?? undefined}
      submitLabel="توجيه"
      submitDisabled={pharmacyId === ""}
      isPending={isPending}
      onClose={onClose}
      onSubmit={() => void assign()}
    >
      <Field label="الصيدلية" htmlFor="rx-pharmacy" hint="يصل إشعار إلى الصيدلية وإلى المريض">
        <SearchableSelect
          id="rx-pharmacy"
          value={pharmacyId}
          onChange={setPharmacyId}
          options={(pharmacies ?? [])
            .filter((p) => p.id !== prescription.pharmacyId)
            .map((p) => ({ value: p.id, label: p.name, hint: p.governorate?.name }))}
          placeholder={error ? "تعذّر تحميل الصيدليات" : isLoading ? "جاري التحميل..." : "— اختر —"}
          emptyMessage="لا صيدليات مفعّلة"
        />
      </Field>
    </FormDialog>
  );
}

/** «تم التوصيل» carries the name of who dispensed it, as on the pharmacy's own screen. */
function DeliverDialog({ prescription, onClose, onDone }: DialogProps) {
  const [pharmacistName, setPharmacistName] = useState("");
  const { mutate: deliver, isPending } = useMutation(
    async () =>
      apiFetch(`/api/prescriptions/${prescription.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "delivered", pharmacistName: pharmacistName.trim() }),
      }),
    { successMessage: "سُجّل تسليم الوصفة", onSuccess: onDone }
  );
  return (
    <FormDialog
      open
      title="تم التوصيل"
      description={`${prescription.recipient?.name ?? "الصيدلية"} — ${patientOf(prescription)?.name ?? ""}`}
      submitLabel="تأكيد التسليم"
      submitDisabled={pharmacistName.trim().length < 2}
      isPending={isPending}
      onClose={onClose}
      onSubmit={() => void deliver()}
    >
      <Field label="اسم الصيدلي" htmlFor="rx-pharmacist" hint="كما أبلغتك به الصيدلية — يُطبع على الوصفة">
        <input
          id="rx-pharmacist"
          className={fieldClass}
          value={pharmacistName}
          onChange={(e) => setPharmacistName(e.target.value)}
          maxLength={120}
        />
      </Field>
    </FormDialog>
  );
}
