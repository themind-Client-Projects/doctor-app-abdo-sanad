"use client";

import { useCallback, useMemo, useState } from "react";
import { FlaskConical } from "lucide-react";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useStageMutation } from "@/hooks/use-stage-mutation";
import { useWorklist } from "@/hooks/use-worklist";
import { DataTable, type Column } from "@/components/data/data-table";
import { PageHeader } from "@/components/data/crud-kit";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { PipelineStrip, StagePill } from "@/components/data/status-pipeline";
import { NextStageButton } from "@/components/features/clinical/next-stage-button";
import { PatientCell } from "@/components/features/clinical/patient-cell";
import { SampleResultDialog } from "@/components/features/clinical/result-views";
import { readResults } from "@/components/features/clinical/result-rows";
import { LAB_SENT, LAB_STAGES, type NextRung } from "@/lib/clinical-stages";
import { formatDateTime, formatNumber } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// المختبر (req L455-463) — 6 مراحل للعينة
//
// The lab writes the figures and usually moves its own samples; the call centre
// watches, opens a result to answer a caller, and presses a stage a lab phoned
// in. The step offered is the server's: one rung, and never a sample «sent»
// with nothing in it.
// ─────────────────────────────────────────────────────────────

type Sample = {
  id: string;
  sampleType: string;
  status: string;
  results: unknown;
  createdAt: string;
  order: { id: string; orderNumber: string } | null;
  patient: { id: string; name: string | null; phone: string | null } | null;
  provider: { id: string; name: string | null };
  doctorName: string | null;
  next: NextRung;
};

const EMPTY = { status: "", q: "" };

export default function LabPage() {
  const filters = useServerFilters(EMPTY);
  const { data, isLoading, error, refetch, counts, summary, isPartial } = useWorklist<Sample>({
    url: "/api/lab-samples",
    params: filters.params,
    refreshInterval: 30_000,
  });
  const [viewing, setViewing] = useState<Sample | null>(null);

  const refresh = useCallback(() => void refetch(), [refetch]);
  const { setStage: advance, isPending } = useStageMutation("/api/lab-samples", refresh);

  const columns: Column<Sample>[] = useMemo(
    () => [
      {
        key: "sample",
        header: "العينة",
        render: (r) => <p className="truncate font-medium text-foreground">{r.sampleType}</p>,
        sortValue: (r) => r.sampleType,
      },
      {
        key: "patient",
        header: "المريض",
        render: (r) => <PatientCell patient={r.patient} order={r.order} doctorName={r.doctorName} missing="عينة بلا طلب" showFile />,
        sortValue: (r) => r.patient?.name ?? "",
      },
      {
        key: "lab",
        header: "المختبر",
        secondary: true,
        render: (r) => <span className="text-xs text-muted-foreground">{r.provider.name ?? "مختبر غير متاح"}</span>,
        sortValue: (r) => r.provider.name ?? "",
      },
      {
        key: "status",
        header: "المرحلة",
        render: (r) => <StagePill stages={LAB_STAGES} value={r.status} />,
      },
      {
        key: "createdAt",
        header: "الاستلام",
        secondary: true,
        render: (r) => <span className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(r.createdAt)}</span>,
        sortValue: (r) => new Date(r.createdAt).getTime(),
      },
    ],
    []
  );

  return (
    <div className="space-y-5">
      <PageHeader title="المختبر" subtitle="٦ مراحل للعينة — من الاستلام حتى إرسال النتيجة للمريض" icon={FlaskConical} />

      <PipelineStrip
        stages={LAB_STAGES}
        counts={counts}
        active={filters.values.status || null}
        onSelect={(key) => filters.set("status", key ?? "")}
        isLoading={!summary && !error}
        error={summary ? null : error}
      />

      <ServerFilterBar
        idPrefix="lab"
        search={{ placeholder: "بحث بنوع العينة أو المريض أو الهاتف أو المختبر..." }}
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
        emptyMessage={filters.isActive ? "لا نتائج مطابقة" : "لا توجد عينات"}
        actions={(r) => {
          const measured = readResults(r.results).length;
          return (
            <div className="flex items-center justify-end gap-1.5">
              {measured > 0 ? (
                <button
                  type="button"
                  onClick={() => setViewing(r)}
                  className="whitespace-nowrap rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                >
                  النتيجة ({formatNumber(measured)})
                </button>
              ) : null}
              <NextStageButton
                next={r.next}
                onAdvance={(key) => void advance(r.id, key)}
                disabled={isPending}
                label={`عينة ${r.sampleType}`}
                confirm={
                  r.next && LAB_SENT.includes(r.next.key)
                    ? r.next.key === "sent_to_patient"
                      ? `تظهر الأرقام في «نتائجي» لدى ${r.patient?.name ?? "المريض"} ويصله إشعار. لا يمكن التراجع.`
                      : `يصل إشعار بالنتيجة إلى ${r.doctorName ?? "الطبيب"}. لا يمكن التراجع.`
                    : undefined
                }
              />
            </div>
          );
        }}
      />

      <SampleResultDialog sample={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}
