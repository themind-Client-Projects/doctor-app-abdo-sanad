"use client";

import { useCallback, useMemo, useState } from "react";
import { Inbox } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Choices, Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill, Tabs, type PillTone } from "@/components/data/crud-kit";
import { PhoneLink } from "@/components/features/clinical/patient-cell";
import { OrderRequestDetails } from "@/components/features/orders/order-request-details";
import {
  INCOMING_REJECT_REASON_LABELS,
  INCOMING_SOURCE_LABELS,
  INCOMING_STAGE_LABELS,
  labelOf,
  type IncomingRejectReason,
} from "@/lib/labels";
import { formatCurrency, formatShortDate, formatTime } from "@/lib/format";
import { baghdadDayKey } from "@/lib/time";

// ─────────────────────────────────────────────────────────────
// جدول العمل الوارد — owner's answers #9–#16.
//
// One table for everything sent to a lab, pharmacy or radiology centre, with
// the nine columns the owner listed in #9 in his order: اسم المريض · المرسل ·
// استلمت · العنوان · الوقت · الحالة · المبلغ · جهزت · أرسلت. The three step
// columns are where the buttons live (#10): a step not yet reached shows «—»,
// the next one shows its button, and a step taken shows the time it was taken,
// stamped by the server.
//
// Mounted twice: on /dashboard/incoming for the section, and on
// /admin/incoming for the admin, who sees every section's work but may only
// undo (#11) — the presses are the section's own record of its own work.
// ─────────────────────────────────────────────────────────────

type Stage = keyof typeof INCOMING_STAGE_LABELS;
type Action = "receive" | "prepare" | "send";

type Row = {
  key: string;
  sourceType: keyof typeof INCOMING_SOURCE_LABELS;
  sourceId: string;
  partnerId: string;
  partnerName: string | null;
  reference: string;
  title: string;
  patient: { id: string; name: string | null; phone: string | null };
  address: string | null;
  sender: { kind: string; label: string; name: string | null };
  arrivedAt: string;
  amount: number | null;
  cashDue?: boolean;
  currency: string;
  stage: Stage;
  receivedAt: string | null;
  preparedAt: string | null;
  sentAt: string | null;
  rejectedAt: string | null;
  rejectReason: string | null;
  next: Action | null;
  canReject: boolean;
  undo: { allowed: boolean; until: string | null; reason: string | null };
  linkedPrescriptions: number;
  note: string | null;
  blocked: "held" | "lapsed" | null;
  resultMissing: boolean;
  request: { notes: string | null; intake: unknown } | null;
  needsPharmacist: boolean;
  refusalGoesTo: keyof typeof REFUSAL;
};

/** Where a refusal lands, said before and after it is made. */
const REFUSAL = {
  call_centre: { before: "يعود إلى مركز الاتصال لتوجيهه لجهة أخرى", after: "رُفض الطلب وعاد إلى مركز الاتصال" },
  doctor: { before: "يعود إلى الطبيب الذي أرسله", after: "رُفض الطلب وأُبلغ الطبيب المُرسل" },
  patient: { before: "يختار المريض صيدلية أخرى، ويُبلَّغ الطبيب", after: "رُفضت الوصفة وأُبلغ المريض والطبيب" },
} as const;

type TableRow = Row & { id: string };

const STAGE_TONE: Record<Stage, PillTone> = {
  new: "info",
  received: "warning",
  prepared: "positive",
  sent: "neutral",
  rejected: "danger",
};

const ACTION_LABEL: Record<Action, string> = {
  receive: "استلمت",
  prepare: "جهزت",
  send: "أرسلت",
};

/** «رفض» sits where the next press would be: «استلمت» on new work, and further
 *  along on a paper whose date ran out while it was being prepared. */
const REFUSAL_COLUMN: Partial<Record<Stage, Action>> = { new: "receive", received: "prepare", prepared: "send" };

/** Which step column each press fills, and the stamp it reads. */
const STEP_COLUMNS: { action: Action; at: "receivedAt" | "preparedAt" | "sentAt"; stage: Stage }[] = [
  { action: "receive", at: "receivedAt", stage: "received" },
  { action: "prepare", at: "preparedAt", stage: "prepared" },
  { action: "send", at: "sentAt", stage: "sent" },
];

const TABS = [
  { key: "current", label: "الطلبات الجارية" },
  { key: "archive", label: "المكتملة / الأرشيف" },
] as const;

export function IncomingWorkScreen({ mode }: { mode: "section" | "admin" }) {
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("current");
  const [rejecting, setRejecting] = useState<Row | null>(null);
  // #28/#38 — «أرسلت» on a billed referral: the patient paid the section cash.
  const [confirmingCash, setConfirmingCash] = useState<Row | null>(null);

  // «أرسلت» on a prescription: who dispensed it. Kept between rows — the same
  // person usually dispenses the next one.
  const [dispensing, setDispensing] = useState<Row | null>(null);
  const [pharmacist, setPharmacist] = useState("");

  const [undoing, setUndoing] = useState<Row | null>(null);

  const { data, meta, isLoading, error, refetch } = useDashboardData<Row[]>({
    url: "/api/incoming",
    params: { tab },
    refreshInterval: 30_000,
  });
  const refresh = useCallback(() => void refetch(), [refetch]);

  const rows: TableRow[] | null = useMemo(
    () => (data ? data.map((r) => ({ ...r, id: r.key })) : null),
    [data]
  );

  const { mutate: act, isPending } = useMutation(
    async (row: Row, action: Action, extra: { cashReceived?: true; pharmacistName?: string } = {}) =>
      apiFetch(`/api/incoming/${row.sourceType}/${row.sourceId}`, {
        method: "POST",
        body: JSON.stringify({
          action,
          ...extra,
          // The admin acts across sections, so names the one it means.
          ...(mode === "admin" ? { partnerId: row.partnerId } : {}),
        }),
      }),
    { successMessage: null, onSuccess: refresh }
  );

  // Its own call, so it can say it worked: the press buttons change the row in
  // front of you, an undo in the archive makes the row leave the tab.
  const { mutate: undo, isPending: undoPending } = useMutation(
    async (row: Row) =>
      apiFetch(`/api/incoming/${row.sourceType}/${row.sourceId}`, {
        method: "POST",
        body: JSON.stringify({ action: "undo", ...(mode === "admin" ? { partnerId: row.partnerId } : {}) }),
      }),
    {
      successMessage: "تم التراجع عن الخطوة",
      onSuccess: () => {
        setUndoing(null);
        refresh();
      },
    }
  );

  const { columns, waiting } = useMemo(() => {
    const cell = (r: TableRow, s: (typeof STEP_COLUMNS)[number]) => (
        <StepCell
          row={r}
          step={s}
          disabled={isPending}
          onPress={() =>
            s.action !== "send"
              ? void act(r, s.action)
              : r.cashDue
                ? setConfirmingCash(r)
                : r.needsPharmacist
                  ? setDispensing(r)
                  : void act(r, "send")
          }
          onUndo={() => setUndoing(r)}
          onReject={() => setRejecting(r)}
        />
    );
    const step = (s: (typeof STEP_COLUMNS)[number]): Column<TableRow> => ({
      key: s.action,
      header: ACTION_LABEL[s.action],
      // The card lists the steps taken; the one it waits for is its button.
      phone: (r) => (r[s.at] ? "line" : "hide"),
      render: (r) => cell(r, s),
    });
    /** The step this row waits for — the card's buttons on a phone. */
    const waiting = (r: TableRow) => {
      const s = STEP_COLUMNS.find((s) => s.action === (r.next ?? (r.canReject ? REFUSAL_COLUMN[r.stage] : null)));
      return s ? cell(r, s) : null;
    };

    const cols: Column<TableRow>[] = [
      {
        key: "patient",
        header: "اسم المريض",
        phone: "title",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{r.patient.name ?? "حساب محذوف"}</p>
            {/* Nine columns share the table: long words wrap, no button is cut. */}
            <p className="truncate text-xs text-muted-foreground md:max-w-44 md:whitespace-normal">
              {r.title.startsWith(INCOMING_SOURCE_LABELS[r.sourceType]) ? "" : `${INCOMING_SOURCE_LABELS[r.sourceType]} · `}
              {r.title}
              {r.linkedPrescriptions > 0 ? ` · مع وصفة` : ""}
            </p>
            <PhoneLink phone={r.patient.phone} />
            {/* What was typed at booking: «CBC وفيتامين د» was stored, and the
                lab had to phone to learn which test it was for. */}
            {r.request ? <OrderRequestDetails order={r.request} className="mt-1 md:max-w-44" /> : null}
            {/* The row shows one line; a lab cannot draw for tests it cannot
                read. The doctor's sheet opens for the section holding it. */}
            {r.sourceType !== "order" ? (
              <a
                href={`/${r.sourceType === "prescription" ? "prescriptions" : "referrals"}/${r.sourceId}/print`}
                target="_blank"
                rel="noopener"
                className="block w-fit text-xs text-primary hover:underline max-md:py-1.5 max-md:text-[13px]"
              >
                عرض الطلب
              </a>
            ) : null}
          </div>
        ),
        sortValue: (r) => r.patient.name ?? "",
      },
      {
        key: "sender",
        header: "المرسل",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate text-foreground md:max-w-32 md:whitespace-normal">{r.sender.name ?? r.sender.label}</p>
            {r.sender.name ? <p className="truncate text-xs text-muted-foreground">{r.sender.label}</p> : null}
          </div>
        ),
        sortValue: (r) => r.sender.name ?? r.sender.label,
      },
      step(STEP_COLUMNS[0]),
      {
        key: "address",
        header: "العنوان",
        render: (r) => <span className="text-xs text-muted-foreground md:block md:min-w-28 md:max-w-40">{r.address ?? "—"}</span>,
      },
      {
        key: "arrivedAt",
        header: "الوقت",
        render: (r) => (
          // Two lines in a table: nine columns share its width.
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {formatShortDate(r.arrivedAt)} <span className="md:block">{formatTime(r.arrivedAt)}</span>
          </span>
        ),
        sortValue: (r) => new Date(r.arrivedAt).getTime(),
      },
      {
        key: "stage",
        header: "الحالة",
        phone: (r) => (r.note || r.rejectReason ? "line" : "badge"),
        render: (r) => (
          <div className="space-y-1">
            {/* The order is finished, this section's part of it is not. */}
            {r.resultMissing ? (
              <Pill tone="warning">لم تُرسل النتيجة</Pill>
            ) : (
              <Pill tone={STAGE_TONE[r.stage]}>{INCOMING_STAGE_LABELS[r.stage]}</Pill>
            )}
            {r.note ? <p className="min-w-28 text-xs font-medium text-destructive">{r.note}</p> : null}
            {r.rejectReason ? <p className="text-xs text-muted-foreground">{r.rejectReason}</p> : null}
          </div>
        ),
      },
      {
        key: "amount",
        header: "المبلغ",
        align: "end",
        // «—», not 0: a prescription or a referral carries no price, and an
        // order nobody has priced yet has no amount to collect. A zero would
        // tell the pharmacy to hand the medicine over for nothing.
        render: (r) => (
          <span className="whitespace-nowrap text-foreground">
            {r.amount === null ? "—" : formatCurrency(r.amount)}
          </span>
        ),
        sortValue: (r) => r.amount ?? -1,
      },
      step(STEP_COLUMNS[1]),
      step(STEP_COLUMNS[2]),
    ];

    if (mode === "admin") {
      cols.unshift({
        key: "partner",
        header: "القسم",
        render: (r) => <span className="text-foreground">{r.partnerName ?? "—"}</span>,
        sortValue: (r) => r.partnerName ?? "",
      });
    }
    return { columns: cols, waiting };
  }, [act, isPending, mode]);

  return (
    <div className="space-y-5">
      <PageHeader
        title={mode === "admin" ? "العمل الوارد للأقسام" : "الطلبات الواردة"}
        subtitle={
          mode === "admin"
            ? "عمل المختبرات والصيدليات ومراكز الأشعة — التراجع بعد 5 دقائق للأدمن فقط"
            : "كل ما يُرسل إليك — استلمت ثم جهزت ثم أرسلت. يُحدَّث كل 30 ثانية"
        }
        icon={Inbox}
      />

      <Tabs label="عرض الطلبات" tabs={TABS} value={tab} onChange={setTab} />

      <DataTable
        rows={rows}
        columns={columns}
        phoneActions={waiting}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        searchable={(r) =>
          `${r.patient.name ?? ""} ${r.patient.phone ?? ""} ${r.sender.name ?? ""} ${r.reference} ${r.title} ${r.partnerName ?? ""}`
        }
        searchPlaceholder="بحث بالمريض أو المرسل أو الرقم..."
        filters={[
          {
            key: "stage",
            label: "كل الحالات",
            options: Object.entries(INCOMING_STAGE_LABELS).map(([value, label]) => ({ value, label })),
            match: (r, v) => r.stage === v,
          },
          {
            key: "source",
            label: "كل الأنواع",
            options: Object.entries(INCOMING_SOURCE_LABELS).map(([value, label]) => ({ value, label })),
            match: (r, v) => r.sourceType === v,
          },
        ]}
        isPartial={Boolean(meta?.page?.hasMore)}
        emptyMessage={tab === "current" ? "لا طلبات جارية" : "لا شيء في الأرشيف بعد"}
      />

      <FormDialog
        open={confirmingCash !== null}
        title="تأكيد استلام المبلغ النقدي"
        description={confirmingCash ? `${confirmingCash.patient.name ?? ""} — ${confirmingCash.reference}` : ""}
        submitLabel="تم الاستلام — أرسل"
        onClose={() => setConfirmingCash(null)}
        onSubmit={() => {
          const row = confirmingCash;
          setConfirmingCash(null);
          if (row) void act(row, "send", { cashReceived: true });
        }}
        isPending={isPending}
      >
        <p className="text-sm text-foreground">
          تم استلام المبلغ النقدي من المريض:{" "}
          <span className="font-bold">
            {confirmingCash?.amount === null || confirmingCash?.amount === undefined
              ? "—"
              : formatCurrency(confirmingCash.amount)}
          </span>
          . يُسجَّل المبلغ ديناً للتطبيق بذمتك، وتُضاف حصتك إلى محفظتك فوراً.
        </p>
      </FormDialog>

      <FormDialog
        open={dispensing !== null}
        title="صرف الوصفة"
        description={dispensing ? `${dispensing.patient.name ?? ""} — ${dispensing.reference}` : ""}
        submitLabel="أرسلت"
        submitDisabled={pharmacist.trim().length < 2}
        onClose={() => setDispensing(null)}
        onSubmit={() => {
          const row = dispensing;
          setDispensing(null);
          if (row) void act(row, "send", { pharmacistName: pharmacist.trim() });
        }}
        isPending={isPending}
      >
        <Field label="اسم الصيدلي" htmlFor="dispensing-name" hint="يُحفظ على الوصفة">
          <input
            id="dispensing-name"
            className={fieldClass}
            value={pharmacist}
            maxLength={120}
            onChange={(e) => setPharmacist(e.target.value)}
          />
        </Field>
      </FormDialog>

      <FormDialog
        open={undoing !== null}
        title="التراجع عن الخطوة"
        description={
          undoing
            ? `سيُمحى تسجيل «${INCOMING_STAGE_LABELS[undoing.stage]}» لطلب ${undoing.patient.name ?? ""}${
                undoing.partnerName ? ` عند ${undoing.partnerName}` : ""
              } ويعود إلى الخطوة السابقة.`
            : ""
        }
        submitLabel="تراجع"
        submitTone="danger"
        onClose={() => setUndoing(null)}
        onSubmit={() => undoing && void undo(undoing)}
        isPending={undoPending}
      />

      {rejecting ? (
        <RejectDialog
          key={rejecting.key}
          row={rejecting}
          onClose={() => setRejecting(null)}
          onDone={() => {
            setRejecting(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * A time alone is enough today; an older step needs its date. On two lines in
 * the table: on one, yesterday's work pushed «أرسلت» off a laptop's screen.
 */
function StepTime({ at }: { at: string }) {
  const today = baghdadDayKey(new Date(at)) === baghdadDayKey(new Date());
  return (
    <span className="whitespace-nowrap text-xs text-foreground">
      {today ? null : `${formatShortDate(at)} `}
      <span className="md:block">{formatTime(at)}</span>
    </span>
  );
}

/* --------------------------------- cells ---------------------------------- */

function StepCell({
  row,
  step,
  disabled,
  onPress,
  onUndo,
  onReject,
}: {
  row: Row;
  step: (typeof STEP_COLUMNS)[number];
  disabled: boolean;
  onPress: () => void;
  onUndo: () => void;
  onReject: () => void;
}) {
  const at = row[step.at];

  if (at) {
    // The undo sits on the step it takes back — only the most recent press is
    // undoable, so it can only ever appear in one column.
    const undoHere = row.undo.allowed && row.stage === step.stage;
    return (
      <div className="space-y-0.5">
        <StepTime at={at} />
        {undoHere ? (
          <button
            type="button"
            onClick={onUndo}
            disabled={disabled}
            className="block whitespace-nowrap text-xs text-primary hover:underline disabled:opacity-50 max-md:py-1.5 max-md:text-[13px] max-md:font-semibold"
          >
            تراجع{row.undo.until ? <span className="md:block"> (حتى {formatTime(row.undo.until)})</span> : null}
          </button>
        ) : null}
      </div>
    );
  }

  // «زر (رفض) بجانب زر (استلمت) في حالة الطلب الجديد فقط» — #15
  const refusable = row.canReject && REFUSAL_COLUMN[row.stage] === step.action;
  if (row.next === step.action || refusable) {
    return (
      <div className="flex items-center gap-1.5">
        {row.next === step.action ? <button
          type="button"
          onClick={onPress}
          disabled={disabled}
          className="whitespace-nowrap rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
          aria-label={`${ACTION_LABEL[step.action]} — ${row.patient.name ?? ""}`}
        >
          {ACTION_LABEL[step.action]}
        </button> : null}
        {refusable ? (
          <button
            type="button"
            onClick={onReject}
            disabled={disabled}
            aria-label={`رفض — ${row.patient.name ?? ""}`}
            className="whitespace-nowrap rounded-lg border border-red-500/40 px-3 py-1.5 text-xs font-semibold text-red-600 transition-colors hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400"
          >
            رفض
          </button>
        ) : null}
      </div>
    );
  }

  return <span className="text-xs text-muted-foreground">—</span>;
}

/* ---------------------------------- رفض ----------------------------------- */

const REJECT_REASONS = (Object.keys(INCOMING_REJECT_REASON_LABELS) as IncomingRejectReason[]).map((key) => ({
  key,
  label: labelOf(INCOMING_REJECT_REASON_LABELS, key),
}));

function RejectDialog({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone: () => void }) {
  // A lapsed paper has its reason already; the section may still write another.
  const lapsed = row.blocked === "lapsed";
  const [reason, setReason] = useState<IncomingRejectReason | "">(lapsed ? "other" : "");
  const [note, setNote] = useState(lapsed ? (row.note ?? "") : "");

  const { mutate: submit, isPending } = useMutation(
    async () =>
      apiFetch(`/api/incoming/${row.sourceType}/${row.sourceId}`, {
        method: "POST",
        body: JSON.stringify({ action: "reject", reason, ...(note.trim() ? { note: note.trim() } : {}) }),
      }),
    {
      successMessage: REFUSAL[row.refusalGoesTo].after,
      onSuccess: onDone,
    }
  );

  return (
    <FormDialog
      open
      title="رفض الطلب"
      description={`${row.patient.name ?? ""} — ${REFUSAL[row.refusalGoesTo].before}`}
      onClose={onClose}
      onSubmit={() => void submit()}
      isPending={isPending}
      submitLabel="رفض الطلب"
      submitTone="danger"
      submitDisabled={reason === "" || (reason === "other" && note.trim() === "")}
    >
      <Choices name="reject-reason" legend="السبب" options={REJECT_REASONS} value={reason} onChange={setReason} />
      <Field
        label="ملاحظة"
        htmlFor="reject-note"
        hint={reason === "other" ? "مطلوبة عند اختيار «أخرى»" : "اختيارية"}
      >
        <textarea
          id="reject-note"
          className={fieldClass}
          rows={2}
          maxLength={300}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
    </FormDialog>
  );
}
