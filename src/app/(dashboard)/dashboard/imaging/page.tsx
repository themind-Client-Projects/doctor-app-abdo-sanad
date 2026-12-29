"use client";

import { useCallback, useMemo, useState } from "react";
import { FileText, ImageIcon, ScanLine } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useStageMutation } from "@/hooks/use-stage-mutation";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Notice } from "@/components/data/crud-kit";
import { SearchableSelect } from "@/components/data/searchable-select";
import { PipelineStrip, StagePill } from "@/components/data/status-pipeline";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { OrderRequestDetails } from "@/components/features/orders/order-request-details";
import { NextStageButton } from "@/components/features/clinical/next-stage-button";
import { PatientCell } from "@/components/features/clinical/patient-cell";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useWorklist } from "@/hooks/use-worklist";
import { ORDER_HELD, RADIOLOGY_SENT, RADIOLOGY_STAGES, imageLinks, radiologyStagesFor, sendReportText, type NextRung } from "@/lib/clinical-stages";
import { formatDateTime, toDateTimeInput, withRefs } from "@/lib/format";
import { localPhone } from "@/lib/phone";

// ─────────────────────────────────────────────────────────────
// طلبات الأشعة — the centre's own worklist.
//
// Called `/api/dashboard/imaging`, which does not exist.
// `/api/radiology-requests` does, and is already scoped to the caller's centre.
//
// The queue and its ladder worked; the radiologist's actual output did not.
// `report` is a Text column and `images` a Json array of storage URLs, both
// writable through PATCH, and nothing on screen could write either — so a study
// could be walked all the way to "أُرسلت للطبيب" while carrying no report at
// all. The stage asserted a delivery of something that did not exist.
//
// Images are recorded as URLs, not uploaded here: the app has no storage upload
// path wired, and a file picker that silently discarded the file would be worse
// than an honest field. A centre pastes the link its PACS or viewer produces.
// ─────────────────────────────────────────────────────────────

type Study = {
  id: string;
  requestType: string;
  equipmentType: string | null;
  appointmentDate: string | null;
  status: string;
  report: string | null;
  images: unknown;
  order: { id: string; orderNumber: string; cancelled?: boolean } | null;
  patient: { id: string; name: string | null; phone: string | null } | null;
  doctorName: string | null;
  next: NextRung;
};

/** A doctor's request in this centre's incoming table, waiting for its study. */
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

/** Assigned but not finished — what the centre is actually holding. */
const OPEN_ORDER_STATUSES = "ASSIGNED,IN_TRANSIT,ARRIVED,IN_PROGRESS";

export default function ImagingPage() {
  const filters = useServerFilters(EMPTY);
  const { data, isLoading, error, refetch, counts, summary, isPartial } = useWorklist<Study>({
    url: "/api/radiology-requests",
    params: filters.params,
    refreshInterval: 30_000,
  });

  const [booking, setBooking] = useState(false);
  const [reporting, setReporting] = useState<Study | null>(null);
  const [dating, setDating] = useState<Study | null>(null);

  const refresh = useCallback(() => void refetch(), [refetch]);
  const { setStage: advance, isPending } = useStageMutation("/api/radiology-requests", refresh);

  const columns: Column<Study>[] = useMemo(
    () => [
      {
        key: "patient",
        header: "المريض",
        render: (r) => <PatientCell patient={r.patient} order={r.order} doctorName={r.doctorName} missing="فحص بلا طلب" />,
        sortValue: (r) => r.patient?.name ?? "",
      },
      {
        key: "requestType",
        header: "نوع الأشعة",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate text-foreground">{r.requestType}</p>
            {r.equipmentType ? (
              <p className="truncate text-xs text-muted-foreground">{r.equipmentType}</p>
            ) : null}
          </div>
        ),
        sortValue: (r) => r.requestType,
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
        phone: "badge",
        render: (r) => <StagePill stages={radiologyStagesFor(r)} value={r.status} />,
      },
      {
        key: "attachments",
        header: "المرفقات",
        render: (r) => {
          const images = imageLinks(r.images).length;
          const hasReport = Boolean(r.report && r.report.trim());
          if (!hasReport && images === 0) {
            return <span className="text-xs text-muted-foreground">—</span>;
          }
          return (
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              {hasReport ? (
                <span className="inline-flex items-center gap-1">
                  <FileText size={12} aria-hidden />
                  تقرير
                </span>
              ) : null}
              {images > 0 ? (
                <span className="inline-flex items-center gap-1">
                  <ImageIcon size={12} aria-hidden />
                  {images}
                </span>
              ) : null}
            </span>
          );
        },
      },
    ],
    []
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="طلبات الأشعة"
        subtitle="طلبات مركزك — من الموعد حتى إرسال التقرير"
        icon={ScanLine}
        action={{ label: "حجز فحص", onClick: () => setBooking(true) }}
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
        idPrefix="imaging"
        search={{ placeholder: "بحث بنوع الأشعة أو المريض أو الهاتف..." }}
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
        emptyMessage={filters.isActive ? "لا نتائج مطابقة" : "لا طلبات أشعة بعد"}
        actions={(r) => (
          <div className="flex items-center justify-end gap-1.5">
            {r.status === "scheduled" && !r.order?.cancelled ? (
              <button
                type="button"
                onClick={() => setDating(r)}
                className="whitespace-nowrap rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
              >
                {r.appointmentDate ? "تغيير الموعد" : "تحديد الموعد"}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setReporting(r)}
              className="whitespace-nowrap rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
            >
              {RADIOLOGY_SENT.includes(r.status) ? "تصحيح التقرير" : "التقرير"}
            </button>
            <NextStageButton
              next={r.next}
              onAdvance={(key) => void advance(r.id, key)}
              disabled={isPending}
              label={`أشعة ${r.requestType}`}
              confirm={r.next && RADIOLOGY_SENT.includes(r.next.key) ? sendReportText(r) : undefined}
            />
          </div>
        )}
      />

      {booking ? (
        <BookDialog
          onClose={() => setBooking(false)}
          onDone={() => {
            setBooking(false);
            refresh();
          }}
        />
      ) : null}

      {dating ? (
        <AppointmentDialog
          key={dating.id}
          study={dating}
          onClose={() => setDating(null)}
          onDone={() => {
            setDating(null);
            refresh();
          }}
        />
      ) : null}

      {reporting ? (
        <ReportDialog
          key={reporting.id}
          request={reporting}
          onClose={() => setReporting(null)}
          onDone={() => {
            setReporting(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/* -------------------------------- حجز فحص --------------------------------- */

function BookDialog({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: () => void;
}) {
  const [requestType, setRequestType] = useState("");
  const [equipmentType, setEquipmentType] = useState("");
  const [appointmentDate, setAppointmentDate] = useState("");
  /** `order:<id>` or `request:<id>` — one list, since it is one question. */
  const [link, setLink] = useState("");

  const { data: orders, isLoading, error: ordersError, refetch: retryOrders } = useDashboardData<OpenOrder[]>({
    url: "/api/orders",
    params: { limit: "100", status: OPEN_ORDER_STATUSES },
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
    ],
    [incoming, orders]
  );
  const chosen = orders?.find((o) => link === `order:${o.id}`);

  const { mutate: create, isPending } = useMutation(
    async () =>
      apiFetch("/api/radiology-requests", {
        method: "POST",
        body: JSON.stringify({
          requestType: requestType.trim(),
          ...(equipmentType.trim() ? { equipmentType: equipmentType.trim() } : {}),
          // `null` is the schema's "no appointment yet", which is a real state:
          // a walk-in is imaged before anything is booked.
          appointmentDate: appointmentDate ? new Date(appointmentDate).toISOString() : null,
          ...(link.startsWith("order:") ? { orderId: link.slice(6) } : {}),
          ...(link.startsWith("request:") ? { prescriptionId: link.slice(8) } : {}),
        }),
      }),
    { successMessage: "تم تسجيل طلب الأشعة", onSuccess: onDone }
  );

  return (
    <FormDialog
      open
      title="حجز فحص"
      description="يُسجَّل باسم مركزك، ويدخل الطابور في مرحلة «الموعد»"
      onClose={onClose}
      onSubmit={() => void create()}
      isPending={isPending}
      submitDisabled={requestType.trim() === ""}
      submitLabel="تسجيل الطلب"
    >
      <Field label="نوع الأشعة" htmlFor="rq-type" hint="مثال: أشعة صدر — X-Ray">
        <input
          id="rq-type"
          className={fieldClass}
          value={requestType}
          onChange={(e) => setRequestType(e.target.value)}
          maxLength={160}
          placeholder="نوع الفحص المطلوب"
        />
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="الجهاز" htmlFor="rq-equipment" hint="اختياري">
          <input
            id="rq-equipment"
            className={fieldClass}
            value={equipmentType}
            onChange={(e) => setEquipmentType(e.target.value)}
            maxLength={160}
            placeholder="نوع الجهاز"
          />
        </Field>
        <Field label="الموعد" htmlFor="rq-date" hint="اختياري — اتركه فارغاً للحضوري">
          <input
            id="rq-date"
            type="datetime-local"
            className={fieldClass}
            value={appointmentDate}
            onChange={(e) => setAppointmentDate(e.target.value)}
          />
        </Field>
      </div>

      <Field
        label="لأي طلب"
        htmlFor="rq-order"
        hint="طلب طبيب وصلك، أو طلب مُسند إليك. بلا طلب لا يصل التقرير إلى مريض ولا طبيب"
      >
        <SearchableSelect
          id="rq-order"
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

/* --------------------------------- الموعد --------------------------------- */

function AppointmentDialog({ study, onClose, onDone }: { study: Study; onClose: () => void; onDone: () => void }) {
  const before = toDateTimeInput(study.appointmentDate);
  const [at, setAt] = useState(before);
  // A past day tells the patient nothing, so a wrong month would go unnoticed.
  const [openedAt] = useState(() => Date.now());
  const past = at !== "" && new Date(at).getTime() < openedAt;
  const { mutate: save, isPending } = useMutation(
    async () =>
      apiFetch(`/api/radiology-requests/${study.id}`, {
        method: "PATCH",
        body: JSON.stringify({ appointmentDate: new Date(at).toISOString() }),
      }),
    { successMessage: "تم حفظ الموعد", onSuccess: onDone }
  );

  return (
    <FormDialog
      open
      title={before ? "تغيير الموعد" : "تحديد الموعد"}
      description={[study.patient?.name, study.requestType].filter(Boolean).join(" — ")}
      onClose={onClose}
      onSubmit={() => void save()}
      isPending={isPending}
      submitDisabled={at === "" || at === before || past}
      submitLabel="حفظ الموعد"
    >
      <Field label="الموعد" htmlFor="rq-new-date" hint={past ? "اختر وقتاً قادماً" : study.patient ? "يصل المريضَ إشعار به، ويظهر في «نتائجي»" : undefined}>
        <input
          id="rq-new-date"
          type="datetime-local"
          className={fieldClass}
          value={at}
          onChange={(e) => setAt(e.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

/* ------------------------------ تقرير الأشعة ------------------------------ */

function ReportDialog({
  request,
  onClose,
  onDone,
}: {
  request: Study;
  onClose: () => void;
  onDone: () => void;
}) {
  const [report, setReport] = useState(request.report ?? "");
  // One URL per line: the shape a radiographer can paste into, and the shape
  // the column stores once split.
  const [imagesText, setImagesText] = useState(imageLinks(request.images).join("\n"));
  /** Offered from «تم التصوير» only: that is where the next rung is the report. */
  const canPublish = request.status === "imaged" && request.next?.blocked !== ORDER_HELD;
  const [markReady, setMarkReady] = useState(true);
  /** Already sent: a change is a correction. */
  const correcting = RADIOLOGY_SENT.includes(request.status);

  const images = useMemo(
    () =>
      imagesText
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    [imagesText]
  );

  const { mutate: save, isPending } = useMutation(
    async () =>
      apiFetch(`/api/radiology-requests/${request.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          report: report.trim(),
          images,
          ...(canPublish && markReady ? { status: "report_ready" } : {}),
        }),
      }),
    { successMessage: correcting ? "حُفظ التصحيح وأُبلغ به" : "تم حفظ التقرير", onSuccess: onDone }
  );

  return (
    <FormDialog
      open
      title={correcting ? "تصحيح التقرير" : "تقرير الأشعة"}
      description={request.patient?.name ?? request.requestType}
      onClose={onClose}
      onSubmit={() => void save()}
      isPending={isPending}
      submitDisabled={report.trim() === ""}
      submitLabel={correcting ? "حفظ التصحيح" : "حفظ التقرير"}
    >
      {correcting ? (
        <Notice>أُرسل هذا التقرير. يُسجَّل ما كان وما صار، ويصل الطبيبَ والمريضَ إشعار بالتصحيح.</Notice>
      ) : null}
      <Field label="التقرير الطبي" htmlFor="rq-report" hint="قراءة أخصائي الأشعة">
        <textarea
          id="rq-report"
          className={`${fieldClass} h-40 py-2.5`}
          value={report}
          onChange={(e) => setReport(e.target.value)}
          placeholder="الوصف، النتائج، والانطباع"
        />
      </Field>

      <Field
        label="روابط الصور"
        htmlFor="rq-images"
        hint={`رابط https في كل سطر — ${images.length} صورة`}
      >
        <textarea
          id="rq-images"
          className={`${fieldClass} h-24 py-2.5`}
          value={imagesText}
          onChange={(e) => setImagesText(e.target.value)}
          dir="ltr"
          placeholder="https://..."
        />
      </Field>

      {canPublish ? (
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            className="h-4 w-4 accent-primary"
            checked={markReady}
            onChange={(e) => setMarkReady(e.target.checked)}
          />
          نقل الفحص إلى «التقرير الطبي» وإبلاغ المريض
        </label>
      ) : null}
    </FormDialog>
  );
}
