"use client";

import { useCallback, useMemo } from "react";
import { Stethoscope } from "lucide-react";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useStageMutation } from "@/hooks/use-stage-mutation";
import { useWorklist } from "@/hooks/use-worklist";
import { DataTable, type Column } from "@/components/data/data-table";
import { PageHeader, Pill, type PillTone } from "@/components/data/crud-kit";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { PipelineStrip, StagePill } from "@/components/data/status-pipeline";
import { NextStageButton } from "@/components/features/clinical/next-stage-button";
import { PhoneLink } from "@/components/features/clinical/patient-cell";
import { CALL_STAGES, type NextRung } from "@/lib/clinical-stages";
import { ORDER_STATUS_LABELS, labelOf } from "@/lib/labels";
import { formatDateTime, formatRelative } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// إدارة سند (req L445-453) — الاستشارات الأونلاين
//
// The calls patients booked, in the order of their hours. This read a table
// only the seed ever filled, so a real booking never appeared here.
// ─────────────────────────────────────────────────────────────

type Call = {
  id: string;
  date: string;
  status: string;
  stage: string;
  next: NextRung;
  doctor: { name: string | null; phone: string | null; specialty: string | null };
  doctorState: "busy" | "online" | "offline";
  doctorLastSeen: string | null;
  patient: { id: string; name: string | null; phone: string | null } | null;
  order: { orderNumber: string; status: string; paymentStatus: string } | null;
};

const EMPTY = { day: "", stage: "", q: "" };
const DAYS = [
  { value: "upcoming", label: "القادمة" },
  { value: "past", label: "السابقة" },
];

const DOCTOR_STATE: Record<Call["doctorState"], { label: string; tone: PillTone }> = {
  busy: { label: "في جلسة الآن", tone: "warning" },
  online: { label: "متصل الآن", tone: "positive" },
  offline: { label: "غير متصل", tone: "neutral" },
};

/** An ended row says how it ended: a cancelled call was not held. */
const OUTCOME: Record<string, { label: string; tone: PillTone }> = {
  cancelled: { label: "أُلغي الموعد", tone: "danger" },
  no_show: { label: "لم يحضر المريض", tone: "danger" },
};

export default function SanadPage() {
  const filters = useServerFilters(EMPTY);
  const { data, isLoading, error, refetch, counts, summary, isPartial } = useWorklist<Call>({
    url: "/api/sanad-sessions",
    params: { ...filters.params, day: filters.params.day ?? "today" },
    // A waiting room — a patient in «انتظار» is waiting in real time.
    refreshInterval: 15_000,
  });

  const refresh = useCallback(() => void refetch(), [refetch]);
  const { setStage: advance, isPending } = useStageMutation("/api/sanad-sessions", refresh);

  const columns: Column<Call>[] = useMemo(
    () => [
      {
        key: "date",
        header: "وقت الموعد",
        render: (r) => <span className="whitespace-nowrap text-sm text-foreground">{formatDateTime(r.date)}</span>,
        sortValue: (r) => new Date(r.date).getTime(),
      },
      {
        key: "doctor",
        header: "الطبيب",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{r.doctor.name ?? "طبيب غير متاح"}</p>
            {r.doctor.specialty ? <p className="truncate text-xs text-muted-foreground">{r.doctor.specialty}</p> : null}
            <PhoneLink phone={r.doctor.phone} />
          </div>
        ),
        sortValue: (r) => r.doctor.name ?? "",
      },
      {
        key: "doctorState",
        header: "حالة الطبيب",
        render: (r) => (
          <div className="space-y-1">
            <Pill tone={DOCTOR_STATE[r.doctorState].tone}>{DOCTOR_STATE[r.doctorState].label}</Pill>
            {r.doctorState === "offline" ? (
              <p className="whitespace-nowrap text-xs text-muted-foreground">
                {r.doctorLastSeen ? `آخر ظهور ${formatRelative(r.doctorLastSeen)}` : "لم يدخل اللوحة بعد"}
              </p>
            ) : null}
          </div>
        ),
      },
      {
        key: "patient",
        header: "المريض",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate text-foreground">{r.patient?.name ?? "حساب غير متاح"}</p>
            <PhoneLink phone={r.patient?.phone} />
          </div>
        ),
        sortValue: (r) => r.patient?.name ?? "",
      },
      {
        key: "order",
        header: "الطلب والدفع",
        secondary: true,
        render: (r) =>
          r.order ? (
            <div className="text-xs text-muted-foreground">
              <p dir="ltr" className="w-fit">#{r.order.orderNumber.slice(-8)}</p>
              <p>
                {labelOf(ORDER_STATUS_LABELS, r.order.status)} ·{" "}
                {r.order.paymentStatus === "PAID" ? "مدفوع" : r.order.paymentStatus === "REFUNDED" ? "مُسترجع" : "غير مدفوع"}
              </p>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">بلا طلب</span>
          ),
      },
      {
        key: "stage",
        header: "الحالة",
        render: (r) => {
          const ended = OUTCOME[r.status];
          return ended ? <Pill tone={ended.tone}>{ended.label}</Pill> : <StagePill stages={CALL_STAGES} value={r.stage} />;
        },
      },
    ],
    []
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="إدارة سند"
        subtitle="الاستشارات الأونلاين المحجوزة — انتظار، جاري الاتصال، في الجلسة، انتهت"
        icon={Stethoscope}
      />

      <PipelineStrip
        stages={CALL_STAGES}
        counts={counts}
        active={filters.values.stage || null}
        onSelect={(key) => filters.set("stage", key ?? "")}
        isLoading={!summary && !error}
        error={summary ? null : error}
      />

      <ServerFilterBar
        idPrefix="sanad"
        search={{ placeholder: "بحث بالطبيب أو المريض أو الهاتف أو رقم الطلب..." }}
        selects={[{ key: "day", label: "اليوم", placeholder: "اليوم", options: DAYS }]}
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
        emptyMessage={filters.isActive ? "لا نتائج مطابقة" : "لا استشارات أونلاين اليوم"}
        actions={(r) => (
          <NextStageButton
            next={r.next}
            onAdvance={(key) => void advance(r.id, key)}
            disabled={isPending}
            label={`استشارة ${r.patient?.name ?? ""}`}
            confirm={
              r.next?.key === "ended"
                ? "يُسجَّل الموعد مكتملاً ويصل المريض إشعار بذلك. لا يمكن التراجع."
                : undefined
            }
          />
        )}
      />
    </div>
  );
}
