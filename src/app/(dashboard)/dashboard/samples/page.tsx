"use client";

import { useCallback, useMemo, useState } from "react";
import { FlaskConical } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useStageMutation } from "@/hooks/use-stage-mutation";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Notice } from "@/components/data/crud-kit";
import { SearchableSelect } from "@/components/data/searchable-select";
import {
  ResultRows,
  readResults,
  resultsComplete,
  toResultsObject,
  type ResultRow,
} from "@/components/features/clinical/result-rows";
import { PipelineStrip, StagePill } from "@/components/data/status-pipeline";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { OrderRequestDetails } from "@/components/features/orders/order-request-details";
import { NextStageButton } from "@/components/features/clinical/next-stage-button";
import { PatientCell } from "@/components/features/clinical/patient-cell";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useWorklist } from "@/hooks/use-worklist";
import { LAB_SENT, LAB_STAGES, ORDER_HELD, type NextRung } from "@/lib/clinical-stages";
import { formatDateTime, withRefs } from "@/lib/format";
import { localPhone } from "@/lib/phone";

// ─────────────────────────────────────────────────────────────
// عينات المختبر — the lab's own worklist.
//
// The queue and its ladder worked. The two things a lab actually does did not:
//
//  1. **استلام عينة.** `POST /api/lab-samples` has always existed and pins the
//     sample to the caller's own lab from the session — nothing on screen could
//     call it, so a lab's worklist could only ever contain rows somebody else
//     had created. Walk-ins were unrecordable.
//
//  2. **تسجيل النتيجة.** `results` is a Json column on the sample and the PATCH
//     endpoint takes it. The screen could move a sample to "النتيجة جاهزة"
//     while the result itself existed nowhere — a stage that asserted a finding
//     the record did not hold.
//
// A sample is linked to the lab's own assigned order, or to a doctor's request
// in its incoming table — that link is how the result finds its patient. Both
// stay optional, so a walk-in is still recordable.
// ─────────────────────────────────────────────────────────────

type Sample = {
  id: string;
  sampleType: string;
  status: string;
  results: unknown;
  createdAt: string;
  order: { id: string; orderNumber: string; cancelled?: boolean } | null;
  request: { id: string; summary: string } | null;
  patient: { id: string; name: string | null; phone: string | null } | null;
  doctorName: string | null;
  next: NextRung;
};

/** A doctor's request in this lab's incoming table, waiting for its sample. */
type Incoming = { sourceType: string; sourceId: string; orderId?: string | null; title: string; patient: { name: string | null; phone: string | null } };

const EMPTY = { status: "", q: "" };

type OpenOrder = {
  id: string;
  orderNumber: string;
  patientName: string;
  patientPhone: string;
  notes: string | null;
  intake: unknown;
};

/** Assigned but not finished — what the lab is actually holding right now. */
const OPEN_ORDER_STATUSES = "ASSIGNED,IN_TRANSIT,ARRIVED,IN_PROGRESS";

export default function LabSamplesPage() {
  const filters = useServerFilters(EMPTY);
  const { data, isLoading, error, refetch, counts, summary, isPartial } = useWorklist<Sample>({
    url: "/api/lab-samples",
    params: filters.params,
    refreshInterval: 30_000,
  });

  const [receiving, setReceiving] = useState(false);
  const [recording, setRecording] = useState<Sample | null>(null);

  const refresh = useCallback(() => void refetch(), [refetch]);
  const { setStage: advance, isPending } = useStageMutation("/api/lab-samples", refresh);

  const columns: Column<Sample>[] = useMemo(
    () => [
      {
        key: "sample",
        header: "العينة",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{r.sampleType}</p>
            <p className="truncate font-mono text-xs text-muted-foreground" dir="ltr">
              {r.id.slice(-8)}
            </p>
          </div>
        ),
        sortValue: (r) => r.sampleType,
      },
      {
        key: "patient",
        header: "المريض",
        render: (r) => <PatientCell patient={r.patient} order={r.order} doctorName={r.doctorName} missing="عينة بلا طلب" />,
        sortValue: (r) => r.patient?.name ?? "",
      },
      {
        key: "results",
        header: "النتيجة",
        align: "end",
        render: (r) => {
          const count = readResults(r.results).length;
          return count > 0 ? (
            <span className="whitespace-nowrap text-xs text-foreground">{count} قياس</span>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          );
        },
        sortValue: (r) => readResults(r.results).length,
      },
      {
        key: "status",
        header: "المرحلة",
        phone: "badge",
        render: (r) => <StagePill stages={LAB_STAGES} value={r.status} />,
      },
      {
        key: "createdAt",
        header: "الاستلام",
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
        title="عينات المختبر"
        subtitle="عيناتك أنت — من الاستلام حتى إرسال النتيجة"
        icon={FlaskConical}
        action={{ label: "استلام عينة", onClick: () => setReceiving(true) }}
      />

      <PipelineStrip
        stages={LAB_STAGES}
        counts={counts}
        active={filters.values.status || null}
        onSelect={(key) => filters.set("status", key ?? "")}
        isLoading={!summary && !error}
        error={summary ? null : error}
      />

      <ServerFilterBar
        idPrefix="samples"
        search={{ placeholder: "بحث بنوع العينة أو المريض أو الهاتف..." }}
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
        emptyMessage={filters.isActive ? "لا نتائج مطابقة" : "لا عينات بعد"}
        actions={(r) => (
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setRecording(r)}
              className="whitespace-nowrap rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
            >
              {LAB_SENT.includes(r.status) ? "تصحيح النتيجة" : "النتيجة"}
            </button>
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
        )}
      />

      {receiving ? (
        <ReceiveDialog
          onClose={() => setReceiving(false)}
          onDone={() => {
            setReceiving(false);
            refresh();
          }}
        />
      ) : null}

      {recording ? (
        <ResultDialog
          key={recording.id}
          sample={recording}
          onClose={() => setRecording(null)}
          onDone={() => {
            setRecording(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/* ------------------------------ استلام عينة ------------------------------- */

function ReceiveDialog({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: () => void;
}) {
  const [sampleType, setSampleType] = useState("");
  /** `order:<id>` or `request:<id>` — one list, since it is one question. */
  const [link, setLink] = useState("");

  const { data: orders, isLoading, error: ordersError, refetch: retryOrders } = useDashboardData<OpenOrder[]>({
    url: "/api/orders",
    params: { limit: "100", status: OPEN_ORDER_STATUSES },
  });
  // The nurse completes a home draw at the patient's door; the tube reaches the
  // lab after that, and its order had already left the list.
  const { data: drawn } = useDashboardData<OpenOrder[]>({
    url: "/api/orders",
    params: { limit: "100", status: "COMPLETED", unsampled: "1" },
  });
  const {
    data: incoming,
    error: incomingError,
    refetch: retryIncoming,
  } = useDashboardData<Incoming[]>({ url: "/api/incoming", params: { tab: "current" } });
  /** A list that did not load is not an empty one: saved unlinked, the result reaches nobody. */
  const listFailed = (ordersError !== null && !orders) || (incomingError !== null && !incoming);

  // A doctor's request first: without it the result had no patient to reach.
  const options = useMemo(
    () => [
      ...(incoming ?? [])
        .filter((r) => r.sourceType === "prescription")
        .map((r) => ({
          value: `request:${r.sourceId}`,
          label: r.patient.name ?? "مريض غير متاح",
          hint: r.title,
        })),
      // The order «استلمت» opened for one of those requests is the same work.
      ...(orders ?? []).filter((o) => !(incoming ?? []).some((r) => r.orderId === o.id)).map((o) => ({
        value: `order:${o.id}`,
        label: o.patientName,
        hint: withRefs(`طلب #${o.orderNumber.slice(-8)} — ${localPhone(o.patientPhone)}`),
      })),
      ...(drawn ?? []).map((o) => ({
        value: `order:${o.id}`,
        label: o.patientName,
        hint: withRefs(`طلب مكتمل بلا عينة #${o.orderNumber.slice(-8)} — ${localPhone(o.patientPhone)}`),
      })),
    ],
    [incoming, orders, drawn]
  );
  const chosen = [...(orders ?? []), ...(drawn ?? [])].find((o) => link === `order:${o.id}`);

  const { mutate: create, isPending } = useMutation(
    async () =>
      apiFetch("/api/lab-samples", {
        method: "POST",
        // The lab is the session's own; the server takes it from there.
        body: JSON.stringify({
          sampleType: sampleType.trim(),
          ...(link.startsWith("order:") ? { orderId: link.slice(6) } : {}),
          ...(link.startsWith("request:") ? { prescriptionId: link.slice(8) } : {}),
        }),
      }),
    { successMessage: "تم تسجيل استلام العينة", onSuccess: onDone }
  );

  return (
    <FormDialog
      open
      title="استلام عينة"
      description="تُسجَّل باسم مختبرك، وتدخل الطابور في مرحلة «استلمت»"
      onClose={onClose}
      onSubmit={() => void create()}
      isPending={isPending}
      submitDisabled={sampleType.trim() === ""}
      submitLabel="تسجيل الاستلام"
    >
      <Field label="نوع العينة" htmlFor="ls-type" hint="مثال: دم وريدي — CBC">
        <input
          id="ls-type"
          className={fieldClass}
          value={sampleType}
          onChange={(e) => setSampleType(e.target.value)}
          maxLength={160}
          placeholder="نوع العينة أو الفحص"
        />
      </Field>

      <Field
        label="لأي طلب"
        htmlFor="ls-order"
        hint="طلب طبيب وصلك، أو طلب مُسند إليك. بلا طلب لا تصل النتيجة إلى مريض ولا طبيب"
      >
        <SearchableSelect
          id="ls-order"
          value={link}
          options={options}
          onChange={setLink}
          placeholder={isLoading ? "جارِ التحميل..." : "— بلا طلب —"}
          searchPlaceholder="ابحث بالمريض أو رقم الطلب..."
          emptyMessage={listFailed ? "تعذّر تحميل الطلبات" : "لا طلبات لديك حالياً"}
          disabled={isLoading}
        />
        {chosen ? <OrderRequestDetails order={chosen} className="mt-2" /> : null}
        {listFailed ? (
          <p className="mt-1.5 text-xs text-destructive">
            تعذّر تحميل قائمة الطلبات —{" "}
            <button
              type="button"
              className="font-semibold underline"
              onClick={() => {
                void retryOrders();
                void retryIncoming();
              }}
            >
              أعد المحاولة
            </button>
          </p>
        ) : null}
      </Field>
    </FormDialog>
  );
}

/* ----------------------------- تسجيل النتيجة ------------------------------ */

function ResultDialog({
  sample,
  onClose,
  onDone,
}: {
  sample: Sample;
  onClose: () => void;
  onDone: () => void;
}) {
  const existing = useMemo(() => readResults(sample.results), [sample.results]);
  const [rows, setRows] = useState<ResultRow[]>(
    existing.length > 0 ? existing : [{ name: "", value: "" }]
  );
  /** Offered from «قيد الفحص» only: that is where the next rung is «جاهزة». */
  const canPublish = sample.status === "testing" && sample.next?.blocked !== ORDER_HELD;
  const [markReady, setMarkReady] = useState(true);
  /** Already with the doctor or the patient: a change is a correction. */
  const correcting = LAB_SENT.includes(sample.status);

  const { mutate: save, isPending } = useMutation<
    { order?: { advanced: boolean; reason: string | null } | null },
    []
  >(
    async () =>
      apiFetch(`/api/lab-samples/${sample.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          results: toResultsObject(rows),
          ...(canPublish && markReady ? { status: "ready" } : {}),
        }),
      }),
    {
      successMessage: correcting ? "حُفظ التصحيح وأُبلغ به" : "تم حفظ النتيجة",
      onSuccess: onDone,
    }
  );

  return (
    <FormDialog
      open
      title={correcting ? "تصحيح النتيجة" : "نتيجة الفحص"}
      description={sample.patient?.name ?? sample.sampleType}
      onClose={onClose}
      onSubmit={() => void save()}
      isPending={isPending}
      submitDisabled={!resultsComplete(rows)}
      submitLabel={correcting ? "حفظ التصحيح" : "حفظ النتيجة"}
    >
      {correcting ? (
        <Notice>أُرسلت هذه النتيجة. يُسجَّل ما كان وما صار، ويصل المريضَ والطبيبَ إشعار بالتصحيح.</Notice>
      ) : null}
      <ResultRows value={rows} onChange={setRows} disabled={isPending} />

      {canPublish ? (
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            className="h-4 w-4 accent-primary"
            checked={markReady}
            onChange={(e) => setMarkReady(e.target.checked)}
          />
          نقل العينة إلى «النتيجة جاهزة» وإبلاغ المريض
        </label>
      ) : null}
    </FormDialog>
  );
}
