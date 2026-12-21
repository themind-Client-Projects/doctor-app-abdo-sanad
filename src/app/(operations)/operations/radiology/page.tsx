"use client";

import { useCallback, useMemo, useState } from "react";
import { ScanLine } from "lucide-react";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useStageMutation } from "@/hooks/use-stage-mutation";
import { useWorklist } from "@/hooks/use-worklist";
import { DataTable, type Column } from "@/components/data/data-table";
import { PageHeader } from "@/components/data/crud-kit";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { PipelineStrip, StagePill } from "@/components/data/status-pipeline";
import { NextStageButton } from "@/components/features/clinical/next-stage-button";
import { PatientCell } from "@/components/features/clinical/patient-cell";
import { StudyReportDialog } from "@/components/features/clinical/result-views";
import { RADIOLOGY_SENT, RADIOLOGY_STAGES, imageLinks, radiologyStagesFor, sendReportText, type NextRung } from "@/lib/clinical-stages";
import { formatDateTime, formatNumber } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// الأشعة (req L465-472) — 5 مراحل
//
// «التقرير الطبي» and «الصور المرفقة» were an icon and a number here. Both open
// now; the centre is still the only one who writes them. The patient reads them
// at the last stage, and not before.
// ─────────────────────────────────────────────────────────────

type Study = {
  id: string;
  requestType: string;
  equipmentType: string | null;
  appointmentDate: string | null;
  status: string;
  report: string | null;
  images: unknown;
  order: { id: string; orderNumber: string } | null;
  patient: { id: string; name: string | null; phone: string | null } | null;
  provider: { id: string; name: string | null };
  doctorName: string | null;
  next: NextRung;
};

const EMPTY = { status: "", q: "" };

export default function RadiologyPage() {
  const filters = useServerFilters(EMPTY);
  const { data, isLoading, error, refetch, counts, summary, isPartial } = useWorklist<Study>({
    url: "/api/radiology-requests",
    params: filters.params,
    refreshInterval: 30_000,
  });
  const [viewing, setViewing] = useState<Study | null>(null);

  const refresh = useCallback(() => void refetch(), [refetch]);
  const { setStage: advance, isPending } = useStageMutation("/api/radiology-requests", refresh);

  const columns: Column<Study>[] = useMemo(
    () => [
      {
        key: "patient",
        header: "المريض",
        render: (r) => <PatientCell patient={r.patient} order={r.order} doctorName={r.doctorName} missing="فحص بلا طلب" showFile />,
        sortValue: (r) => r.patient?.name ?? "",
      },
      {
        key: "requestType",
        header: "نوع الأشعة",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate text-foreground">{r.requestType}</p>
            {r.equipmentType ? <p className="truncate text-xs text-muted-foreground">{r.equipmentType}</p> : null}
          </div>
        ),
        sortValue: (r) => r.requestType,
      },
      {
        key: "center",
        header: "المركز",
        secondary: true,
        render: (r) => <span className="text-xs text-muted-foreground">{r.provider.name ?? "مركز غير متاح"}</span>,
        sortValue: (r) => r.provider.name ?? "",
      },
      {
        key: "appointmentDate",
        header: "الموعد",
        render: (r) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {r.appointmentDate ? formatDateTime(r.appointmentDate) : "بلا موعد"}
          </span>
        ),
        sortValue: (r) => (r.appointmentDate ? new Date(r.appointmentDate).getTime() : 0),
      },
      {
        key: "status",
        header: "المرحلة",
        render: (r) => <StagePill stages={radiologyStagesFor(r)} value={r.status} />,
      },
    ],
    []
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="الأشعة"
        subtitle="٥ مراحل — الموعد ثم التصوير ثم التقرير ثم الصور ثم الإرسال للطبيب والمريض"
        icon={ScanLine}
      />

      <PipelineStrip
        stages={RADIOLOGY_STAGES}
        counts={counts}
        active={filters.values.status || null}
        onSelect={(key) => filters.set("status", key ?? "")}
        isLoading={!summary && !error}
        error={summary ? null : error}
      />

      <ServerFilterBar
        idPrefix="rad"
        search={{ placeholder: "بحث بنوع الأشعة أو المريض أو الهاتف أو المركز..." }}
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
        emptyMessage={filters.isActive ? "لا نتائج مطابقة" : "لا توجد طلبات أشعة"}
        actions={(r) => {
          const images = imageLinks(r.images).length;
          return (
            <div className="flex items-center justify-end gap-1.5">
              {r.report?.trim() || images > 0 ? (
                <button
                  type="button"
                  onClick={() => setViewing(r)}
                  className="whitespace-nowrap rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                >
                  التقرير{images > 0 ? ` · ${formatNumber(images)} صورة` : ""}
                </button>
              ) : null}
              <NextStageButton
                next={r.next}
                onAdvance={(key) => void advance(r.id, key)}
                disabled={isPending}
                label={`أشعة ${r.requestType}`}
                confirm={r.next && RADIOLOGY_SENT.includes(r.next.key) ? sendReportText(r) : undefined}
              />
            </div>
          );
        }}
      />

      <StudyReportDialog study={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}
