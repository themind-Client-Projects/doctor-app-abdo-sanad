"use client";

import { useCallback, useMemo, useState } from "react";
import { Building2, Share2 } from "lucide-react";
import { DataTable, type Column } from "@/components/data/data-table";
import { PageHeader, Tabs, Pill } from "@/components/data/crud-kit";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { SearchableSelect, type SelectOption } from "@/components/data/searchable-select";
import { PipelineStrip, StagePill, useStageCounts, type Stage } from "@/components/data/status-pipeline";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import {
  readAttachments,
  useMyPatients,
  useReferrals,
  type Referral,
  type ReferralAttachment,
} from "@/hooks/use-referrals";
import {
  PARTNER_TYPE_LABELS,
  REFERRAL_PRIORITY_LABELS,
  SERVICE_TYPE_LABELS,
} from "@/lib/labels";
import {
  ClinicalFields,
  emptyClinical,
  isClinicalComplete,
  type ClinicalDraft,
} from "@/components/features/referrals/clinical-fields";
import { ClinicalSection } from "@/components/features/referrals/clinical-section";
import { ReReferDialog } from "@/components/features/referrals/re-refer-dialog";
import {
  KIND_RECIPIENTS,
  REFERRAL_KINDS,
  REFERRAL_KIND_LABELS,
  type ReferralKind,
} from "@/server/services/referral-forms";
import { REFERRAL_EVENT_LABELS, type ReferralEventStatus } from "@/server/services/referral-rules";
import { formatDateTime } from "@/lib/format";
import { PhoneLink } from "@/components/features/clinical/patient-cell";

// ─────────────────────────────────────────────────────────────
// الإحالات داخل المجمّع
//
// A doctor inside a complex sends the patient's case to ITS pharmacy or ITS
// lab; they reply with the result, a description, files and a status.
//
// Only members send from here. A partner who has left the complex still reads
// what they sent and received in it, and finishes what is open; one who never
// was in any gets an explanation rather than an empty table that looks broken.
// ─────────────────────────────────────────────────────────────

const STAGES: readonly Stage[] = [
  { key: "sent", label: "مُرسلة", tone: "info" },
  { key: "received", label: "تم الاستلام", tone: "info" },
  { key: "in_progress", label: "قيد التنفيذ", tone: "warning" },
  { key: "completed", label: "مكتملة", tone: "positive" },
  { key: "cancelled", label: "ملغاة", tone: "danger" },
  { key: "rejected", label: "مرفوضة", tone: "danger" },
];

/** What the RECIPIENT may move a referral to. Mirrors the server's machine. */
const RECIPIENT_NEXT: Record<string, string[]> = {
  sent: ["received", "in_progress", "completed"],
  received: ["in_progress", "completed"],
  in_progress: ["completed"],
  completed: [],
  cancelled: [],
  rejected: [],
};

/** عادي / مهم / عاجل — from `labels.ts`, so the form and the printed sheet agree. */
const PRIORITY_OPTIONS = Object.entries(REFERRAL_PRIORITY_LABELS).map(([value, label]) => ({
  value,
  label,
}));

/**
 * One class for every row action, so the buttons do not drift apart.
 *
 * `whitespace-nowrap` because the cell can now hold up to four controls, and
 * "إعادة الإحالة" is two words — without it the label wraps mid-phrase at
 * narrow widths and the row grows a second line.
 */
const rowActionClass =
  "whitespace-nowrap rounded-lg border border-border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-accent disabled:opacity-50";

const partnerLabel = (type: string) =>
  PARTNER_TYPE_LABELS[type as keyof typeof PARTNER_TYPE_LABELS] ?? type;

const serviceLabel = (key: string | null) =>
  key ? (SERVICE_TYPE_LABELS[key as keyof typeof SERVICE_TYPE_LABELS] ?? key) : "—";

export default function ReferralsPage() {
  const {
    box,
    setBox,
    stage,
    setStage,
    rows,
    all,
    isLoading,
    error,
    refetch,
    complex,
    recipients,
    isContextLoading,
    contextError,
    refetchContext,
    send,
    isSending,
    respond,
    isResponding,
  } = useReferrals("inbox");

  // The hook's own request, read from the same cache.
  const { data: context } = useDashboardData<{ hasReferrals: boolean }>({ url: "/api/referrals/recipients" });
  const hasReferrals = context?.hasReferrals === true;

  // Only the send form needs the patient list, and only members can send.
  const { patients, isLoading: patientsLoading, error: patientsError } = useMyPatients(
    complex !== null
  );
  // «لا مرضى بعد» is true only for a request that ARRIVED and was empty. While
  // it is in flight — it does not even start until the complex context lands —
  // or after it failed, the picker was stating that the doctor has no patients.
  const patientsEmptyMessage = patientsLoading
    ? "جاري تحميل المرضى..."
    : patientsError
      ? "تعذّر تحميل قائمة المرضى"
      : "لا مرضى بعد";

  const [sendOpen, setSendOpen] = useState(false);
  /** Bumped after a successful send so the dialog remounts with empty fields. */
  const [sendResetKey, setSendResetKey] = useState(0);
  const [replyTo, setReplyTo] = useState<Referral | null>(null);
  const [reReferFrom, setReReferFrom] = useState<Referral | null>(null);
  const [viewing, setViewing] = useState<Referral | null>(null);
  const [withdrawing, setWithdrawing] = useState<Referral | null>(null);

  const counts = useStageCounts(all, STAGES, (r) => r.status);

  const columns: Column<Referral>[] = useMemo(
    () => [
      {
        key: "patient",
        header: "المريض",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{r.patientName}</p>
            <PhoneLink phone={r.patientPhone} />
          </div>
        ),
        sortValue: (r) => r.patientName,
      },
      {
        key: "title",
        header: "الطلب",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">
              {r.title}
              {/* «عاجل» was on the printed sheet and nowhere in the list. */}
              {r.priority !== "NORMAL" ? (
                <span className="ms-1.5">
                  <Pill tone={r.priority === "CRITICAL" ? "danger" : "warning"}>
                    {REFERRAL_PRIORITY_LABELS[r.priority as keyof typeof REFERRAL_PRIORITY_LABELS] ?? r.priority}
                  </Pill>
                </span>
              ) : null}
            </p>
            <p className="truncate text-xs text-muted-foreground">{serviceLabel(r.serviceType)}</p>
            {/* The chain, in whichever direction it exists. Without this a
                re-referral is invisible in the list and the two documents look
                unrelated. */}
            {r.parent ? (
              <p className="whitespace-normal text-[11px] text-muted-foreground">
                متابعة لـ <span className="font-mono" dir="ltr">{r.parent.referenceNumber}</span>
              </p>
            ) : null}
            {r.children.length > 0 ? (
              <p className="whitespace-normal text-[11px] text-muted-foreground">
                أُعيدت الإحالة —{" "}
                <span className="inline-block font-mono" dir="ltr">
                  {r.children.map((c) => c.referenceNumber).join("، ")}
                </span>
              </p>
            ) : null}
          </div>
        ),
        sortValue: (r) => r.title,
      },
      {
        key: "party",
        header: "الطرف الآخر",
        render: (r) => {
          // Incoming shows the sender, outgoing the recipient — the column is
          // "who is on the other end", which flips with direction.
          const party = r.direction === "incoming" ? r.fromPartner : r.toPartner;
          return (
            <div className="min-w-0">
              <p className="truncate text-foreground">{party.name}</p>
              <p className="truncate text-xs text-muted-foreground">{partnerLabel(party.type)}</p>
            </div>
          );
        },
        sortValue: (r) => (r.direction === "incoming" ? r.fromPartner.name : r.toPartner.name),
      },
      {
        key: "status",
        header: "الحالة",
        phone: (r) => (r.isExpired ? "line" : "badge"),
        render: (r) => (
          <div className="flex flex-wrap items-center gap-1.5">
            <StagePill stages={STAGES} value={r.status} />
            {/* Expiry was invisible: a 31-day-old referral read «مُرسلة», with
                an enabled «الرد», indistinguishable from a live one. The
                server refuses every write to it but a cancellation. */}
            {r.isExpired ? (
              <span
                className="rounded-lg bg-muted px-2 py-0.5 text-[11px] font-bold text-muted-foreground"
                title={r.expiresAt ? `انتهت في ${formatDateTime(r.expiresAt)}` : undefined}
              >
                منتهية الصلاحية
              </span>
            ) : null}
          </div>
        ),
      },
      {
        key: "result",
        header: "النتيجة",
        render: (r) => {
          const files = readAttachments(r.attachments);
          if (!r.resultSummary && files.length === 0) {
            // Closed with nothing written: nobody is going to answer it.
            return (
              <span className="text-xs text-muted-foreground">
                {RECIPIENT_NEXT[r.status]?.length ? "بانتظار الرد" : "—"}
              </span>
            );
          }
          return (
            <div className="min-w-0">
              {r.resultSummary ? (
                <p className="max-w-[170px] truncate text-xs text-foreground">{r.resultSummary}</p>
              ) : null}
              {files.length > 0 ? (
                <p className="text-xs text-muted-foreground">{files.length} مرفق</p>
              ) : null}
            </div>
          );
        },
      },
      {
        key: "createdAt",
        header: "التاريخ",
        render: (r) => (
          <span className="block w-[88px] whitespace-normal text-xs text-muted-foreground">
            {formatDateTime(r.createdAt)}
          </span>
        ),
        sortValue: (r) => new Date(r.createdAt).getTime(),
      },
    ],
    []
  );

  // A FAILED context read is not a non-member. This branch used to fire on
  // `!isContextLoading && !complex`, and `isLoading` goes false the moment a
  // request fails — so one 500, one dropped connection or one pool timeout
  // replaced the whole screen with «حسابك غير مرتبط بمجمّع طبي»: a confident
  // statement about the reader's own account, with no retry, shown to a
  // genuine member. Non-membership is asserted only from a response.
  if (contextError && !complex) {
    return (
      <div className="space-y-5">
        <PageHeader title="الإحالات" subtitle="إحالة المرضى داخل المجمّع الطبي" icon={Share2} />
        <div className="rounded-2xl border border-border bg-card p-10 text-center">
          <Building2 className="mx-auto mb-3 text-muted-foreground" size={32} />
          <p className="font-medium text-foreground">تعذّر تحميل بيانات المجمّع</p>
          <p className="mt-1.5 text-sm text-muted-foreground">
            لم نتمكن من التحقق من عضويتك في المجمّع. حاول مرة أخرى.
          </p>
          <button
            type="button"
            onClick={() => void refetchContext()}
            className="mt-4 text-sm font-bold text-primary"
          >
            إعادة المحاولة
          </button>
        </div>
      </div>
    );
  }

  // Never in a complex: say so, rather than showing an empty table.
  if (!isContextLoading && !contextError && !complex && !hasReferrals) {
    return (
      <div className="space-y-5">
        <PageHeader title="الإحالات" subtitle="إحالة المرضى داخل المجمّع الطبي" icon={Share2} />
        <div className="rounded-2xl border border-border bg-card p-10 text-center">
          <Building2 className="mx-auto mb-3 text-muted-foreground" size={32} />
          <p className="font-medium text-foreground">حسابك غير مرتبط بمجمّع طبي</p>
          <p className="mt-1.5 text-sm text-muted-foreground">
            الإحالة تتم بين أعضاء المجمّع الواحد — طبيب يحيل مريضاً إلى صيدلية أو مختبر المجمّع
            نفسه. لانتساب حسابك إلى مجمّع، راجع إدارة وريد.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="الإحالات"
        subtitle={complex ? `داخل «${complex.name}»` : "إحالة المرضى داخل المجمّع الطبي"}
        icon={Share2}
        action={
          recipients.length > 0
            ? { label: "إحالة مريض", onClick: () => setSendOpen(true) }
            : undefined
        }
      />

      {complex && recipients.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border bg-card px-4 py-3 text-sm text-muted-foreground">
          لا أعضاء آخرين في مجمعك تُحيل إليهم بعد — تظهر «إحالة مريض» عند انضمام أول عضو.
        </p>
      ) : null}

      {!complex && hasReferrals ? (
        <p className="rounded-xl border border-dashed border-border bg-card px-4 py-3 text-sm text-muted-foreground">
          لم تعد منتسباً إلى مجمّع طبي. إحالاتك السابقة محفوظة هنا، ويمكنك إكمال المفتوح منها، ولا يمكنك إرسال إحالة جديدة.
        </p>
      ) : null}

      {/* Direction. Two lists over one endpoint — `?box=` is a server filter,
          so switching does not fetch every referral and hide half in the browser. */}
      <Tabs
        label="اتجاه الإحالات"
        value={box}
        onChange={setBox}
        tabs={[
          { key: "inbox", label: "الواردة إليّ" },
          { key: "outbox", label: "التي أرسلتها" },
          { key: "all", label: "الكل" },
        ]}
      />

      <PipelineStrip
        stages={STAGES}
        counts={counts}
        active={stage}
        onSelect={setStage}
        isLoading={isLoading}
        error={error}
      />

      <DataTable
        rows={rows}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        searchable={(r) => `${r.patientName} ${r.patientPhone} ${r.title} ${r.fromPartner.name} ${r.toPartner.name}`}
        searchPlaceholder="بحث باسم المريض أو الطلب..."
        emptyMessage={
          // Three different facts. «لا إحالات بعد» claims the complex has none
          // at all — but on «التي أرسلتها» an empty list only means this
          // partner has SENT none, while their inbox may be full.
          stage
            ? "لا إحالات في هذه الحالة"
            : box === "inbox"
              ? "لا إحالات واردة إليك"
              : box === "outbox"
                ? "لم ترسل أي إحالة بعد"
                : "لا إحالات بعد"
        }
        actions={(r) => (
          // Two to a line: four in a row ran off the table on a laptop.
          <div className="flex flex-wrap items-center justify-end gap-1.5 lg:w-[172px]">
            {/* `isExpired` has always been on the row (referral.ts:271) and was
                read nowhere. The server refuses EVERY patch on an expired
                referral except a cancellation ([id]/route.ts:110-118), so the
                recipient could open «الرد», type the lab result, attach the
                files, save — and be refused. «سحب» stays available below,
                because cancelling an expired referral is still allowed. */}
            {r.direction === "incoming" && !r.isExpired && RECIPIENT_NEXT[r.status]?.length ? (
              <button
                type="button"
                onClick={() => setReplyTo(r)}
                disabled={isResponding}
                className={`${rowActionClass} text-foreground`}
              >
                الرد
              </button>
            ) : null}

            {/* The result was one cut-off line and «2 مرفق» with no link: the
                doctor who asked could not open what came back. */}
            <button
              type="button"
              onClick={() => setViewing(r)}
              className={`${rowActionClass} text-foreground`}
            >
              عرض
            </button>

            {/* إعادة الإحالة — available to whichever side is holding the case
                now. A lab that finished a test sends the patient on to the
                pharmacy; a doctor whose result came back re-refers onward.
                Withdrawn documents are excluded: continuing a chain from a
                referral that never happened would assert care that never
                occurred.

                Not for `observed` — a platform role is watching, not treating,
                and the server refuses their send with 422 because they belong
                to no complex. Offering a button that cannot succeed is worse
                than offering none. Nor for one who has left the complex, or
                who refused this patient: they are not theirs to send on. */}
            {complex &&
            r.status !== "cancelled" &&
            r.direction !== "observed" &&
            !(r.direction === "incoming" && r.status === "rejected") &&
            !r.isExpired ? (
              <button
                type="button"
                onClick={() => setReReferFrom(r)}
                disabled={isSending}
                className={`${rowActionClass} text-foreground`}
              >
                إعادة الإحالة
              </button>
            ) : null}

            {/* A new tab, not a route change: the reviewer is mid-worklist and
                the sheet is a document to print, not a place to navigate to. */}
            <a
              href={`/referrals/${r.id}/print`}
              target="_blank"
              rel="noopener noreferrer"
              className={`${rowActionClass} text-muted-foreground`}
            >
              طباعة
            </a>

            {r.direction === "outgoing" && (r.status === "sent" || r.status === "received") ? (
              <button
                type="button"
                onClick={() => setWithdrawing(r)}
                disabled={isResponding}
                className={`${rowActionClass} text-muted-foreground`}
              >
                سحب
              </button>
            ) : null}
          </div>
        )}
      />

      <SendReferralDialog
        key={sendResetKey}
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        recipients={recipients}
        patients={patients.map<SelectOption>((p) => ({
          value: p.id,
          label: p.name ?? "—",
          hint: p.phone ?? undefined,
        }))}
        patientsEmptyMessage={patientsEmptyMessage}
        isPending={isSending}
        onSubmit={async (input) => {
          const created = await send(input);
          // `setSendOpen(false)` alone left every field standing: the dialog is
          // rendered unconditionally, so its useState survives `open={false}`
          // and `reset()` was reachable only through `onClose`. Reopening for
          // the NEXT patient showed the previous patient, title, priority —
          // and their drug list. On a prescription form that is a clinical
          // hazard, not a cosmetic one. The dialog now resets on success.
          if (created) {
            setSendResetKey((k) => k + 1);
            setSendOpen(false);
          }
        }}
      />

      <FormDialog
        open={withdrawing !== null}
        title="سحب الإحالة"
        description={
          withdrawing
            ? `${withdrawing.patientName} — ${withdrawing.title}. يُبلَّغ «${withdrawing.toPartner.name}»${
                withdrawing.orderId ? "، ويُلغى الطلب الذي فُتح للمريض" : ""
              }. لا يمكن التراجع.`
            : undefined
        }
        submitLabel="سحب الإحالة"
        submitTone="danger"
        isPending={isResponding}
        onClose={() => setWithdrawing(null)}
        onSubmit={() => {
          if (!withdrawing) return;
          void respond(withdrawing.id, { status: "cancelled" }).then((done) => {
            if (done) setWithdrawing(null);
          });
        }}
      />

      <ViewDialog referral={viewing} onClose={() => setViewing(null)} />

      <RespondDialog
        referral={replyTo}
        onClose={() => setReplyTo(null)}
        isPending={isResponding}
        onSubmit={async (input) => {
          if (!replyTo) return;
          const updated = await respond(replyTo.id, input);
          if (updated) setReplyTo(null);
        }}
      />

      <ReReferDialog
        source={reReferFrom}
        recipients={recipients}
        isPending={isSending}
        onClose={() => setReReferFrom(null)}
        onSubmit={async (input) => {
          const created = await send(input);
          if (created) setReReferFrom(null);
        }}
      />
    </div>
  );
}

/* ------------------------------ send dialog ------------------------------ */

function SendReferralDialog({
  open,
  onClose,
  recipients,
  patients,
  patientsEmptyMessage,
  isPending,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  /** Every member of the complex, with their type — filtered per document below. */
  recipients: { id: string; name: string; type: string }[];
  patients: SelectOption[];
  patientsEmptyMessage: string;
  isPending: boolean;
  onSubmit: (input: {
    kind: ReferralKind;
    toPartnerId: string;
    patientId: string;
    title: string;
    description?: string;
    priority: string;
    clinical: ClinicalDraft;
  }) => void;
}) {
  const [kind, setKind] = useState<ReferralKind>("PHARMACY");
  const [toPartnerId, setToPartnerId] = useState("");
  const [patientId, setPatientId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState("NORMAL");
  const [clinical, setClinical] = useState<ClinicalDraft>(() => emptyClinical("PHARMACY"));

  const reset = useCallback(() => {
    setKind("PHARMACY");
    setToPartnerId("");
    setPatientId("");
    setTitle("");
    setDescription("");
    setPriority("NORMAL");
    setClinical(emptyClinical("PHARMACY"));
  }, []);

  const close = useCallback(() => {
    reset();
    onClose();
  }, [reset, onClose]);

  /**
   * Changing the document changes the fields AND the eligible recipients.
   *
   * The clinical draft is reset rather than merged: carrying a drug list into a
   * radiology request would submit fields the server rejects, and carrying a
   * safety answer into a prescription would silently store a stale one.
   */
  const changeKind = useCallback((next: ReferralKind) => {
    setKind(next);
    setClinical(emptyClinical(next));
    setToPartnerId("");
  }, []);

  // A prescription goes to a pharmacy, not to a lab. Offering everyone and
  // letting the server refuse would be a round trip and a confusing error.
  const eligible = useMemo<SelectOption[]>(
    () =>
      recipients
        .filter((p) => KIND_RECIPIENTS[kind].includes(p.type))
        .map((p) => ({ value: p.id, label: p.name, hint: partnerLabel(p.type) })),
    [recipients, kind]
  );

  const clinicalReady = isClinicalComplete(kind, clinical);

  return (
    <FormDialog
      open={open}
      title={REFERRAL_KIND_LABELS[kind]}
      description="إلى عضو داخل مجمّعك — تُرسل إلكترونياً ويمكن طباعتها"
      onClose={close}
      isPending={isPending}
      submitLabel="إرسال"
      // Everything the server refuses, refused here first — including the
      // document's own required fields, so a radiology request cannot be sent
      // with the safety questions unanswered.
      submitDisabled={
        !toPartnerId || !patientId || title.trim() === "" || !clinicalReady
      }
      onSubmit={() =>
        onSubmit({
          kind,
          toPartnerId,
          patientId,
          title: title.trim(),
          description: description.trim() || undefined,
          priority,
          clinical,
        })
      }
    >
      <Field label="نوع النموذج" htmlFor="ref-kind">
        <select
          id="ref-kind"
          className={fieldClass}
          value={kind}
          onChange={(e) => changeKind(e.target.value as ReferralKind)}
        >
          {REFERRAL_KINDS.map((k) => (
            <option key={k} value={k}>
              {REFERRAL_KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </Field>

      <Field label="المريض" htmlFor="ref-patient" hint="من مرضاك الذين لديك معهم حجز أو موعد أو إحالة">
        <SearchableSelect
          id="ref-patient"
          value={patientId}
          onChange={setPatientId}
          options={patients}
          placeholder="— اختر المريض —"
          emptyMessage={patientsEmptyMessage}
        />
      </Field>

      <Field
        label="الجهة المستلمة"
        htmlFor="ref-to"
        hint={`${REFERRAL_KIND_LABELS[kind]} تُرسل إلى ${KIND_RECIPIENTS[kind]
          .map((t) => partnerLabel(t))
          .join(" أو ")} فقط`}
      >
        <SearchableSelect
          id="ref-to"
          value={toPartnerId}
          onChange={setToPartnerId}
          options={eligible}
          placeholder="— اختر الجهة —"
          emptyMessage={`لا ${KIND_RECIPIENTS[kind].map((t) => partnerLabel(t)).join(" أو ")} في مجمّعك`}
        />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="عنوان الطلب" htmlFor="ref-title">
          <input
            id="ref-title"
            className={fieldClass}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="صرف علاج / تحليل دم شامل"
            maxLength={160}
          />
        </Field>

        <Field label="مستوى الأولوية" htmlFor="ref-priority">
          <select
            id="ref-priority"
            className={fieldClass}
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          >
            {PRIORITY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <ClinicalFields kind={kind} value={clinical} onChange={setClinical} />

      <Field label="سبب الطلب / التشخيص المبدئي" htmlFor="ref-desc">
        <textarea
          id="ref-desc"
          className={`${fieldClass} h-24 py-2.5`}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={4000}
        />
      </Field>
    </FormDialog>
  );
}

/* ------------------------------ view dialog ------------------------------ */

/** What was asked, what came back in full with its files, and when. */
function ViewDialog({ referral, onClose }: { referral: Referral | null; onClose: () => void }) {
  if (!referral) return null;
  const files = readAttachments(referral.attachments);
  return (
    <FormDialog
      open
      readOnly
      title={referral.title}
      description={`${referral.patientName} — ${referral.fromPartner.name} ← ${referral.toPartner.name}`}
      onClose={onClose}
      onSubmit={onClose}
    >
      {referral.description ? (
        <section>
          <h3 className="mb-1 text-xs font-semibold text-muted-foreground">سبب الطلب</h3>
          <p className="whitespace-pre-wrap text-sm text-foreground">{referral.description}</p>
        </section>
      ) : null}
      <ClinicalSection kind={referral.kind as ReferralKind} clinical={referral.clinical} />
      <section>
        <h3 className="mb-1 text-xs font-semibold text-muted-foreground">النتيجة</h3>
        <p className="whitespace-pre-wrap text-sm text-foreground">
          {referral.resultSummary || (RECIPIENT_NEXT[referral.status]?.length ? "بانتظار الرد" : "لا نتيجة")}
        </p>
        {files.length > 0 ? (
          <ul className="mt-2 space-y-1">
            {files.map((f, i) => (
              <li key={`${f.url}-${i}`}>
                <a href={f.url} target="_blank" rel="noopener noreferrer" className="text-sm text-primary hover:underline">
                  {f.name}
                </a>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
      <section>
        <h3 className="mb-1 text-xs font-semibold text-muted-foreground">المسار</h3>
        <ol className="space-y-1.5">
          {referral.events.map((e) => (
            <li key={e.id} className="text-sm text-foreground">
              {REFERRAL_EVENT_LABELS[e.status as ReferralEventStatus] ?? e.status}
              <span className="ms-2 text-xs text-muted-foreground">{formatDateTime(e.at)}</span>
              {e.note && e.note !== referral.resultSummary?.slice(0, 500) ? (
                <span className="block text-xs text-muted-foreground">{e.note}</span>
              ) : null}
            </li>
          ))}
        </ol>
      </section>
    </FormDialog>
  );
}

/* ----------------------------- respond dialog ---------------------------- */

function RespondDialog({
  referral,
  onClose,
  isPending,
  onSubmit,
}: {
  referral: Referral | null;
  onClose: () => void;
  isPending: boolean;
  onSubmit: (input: {
    status?: string;
    resultSummary?: string;
    attachments?: ReferralAttachment[];
    cashReceived?: boolean;
  }) => void;
}) {
  const [status, setStatus] = useState("");
  // #28/#38 — a lab, radiology centre or pharmacy finishing a referral bills it: the
  // patient paid the centre cash, confirmed as on «مكتمل».
  const [cashReceived, setCashReceived] = useState(false);
  const [resultSummary, setResultSummary] = useState("");
  const [files, setFiles] = useState<ReferralAttachment[]>([]);
  // Remounts the body whenever a different referral is opened, so the fields
  // start from THAT referral's values rather than the previous one's.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  // Closing forgets the draft. Without this, `loadedFor` kept the id of the
  // referral just closed, so reopening the SAME row skipped the re-seed and
  // restored an abandoned result and a pre-selected status — the recipient saw
  // text they had deliberately discarded, ready to save. The sibling dialog
  // (re-refer-dialog.tsx:74) already guards exactly this.
  if (!referral && loadedFor !== null) {
    setLoadedFor(null);
  }

  if (referral && loadedFor !== referral.id) {
    setLoadedFor(referral.id);
    setCashReceived(false);
    setStatus("");
    setResultSummary(referral.resultSummary ?? "");
    setFiles(readAttachments(referral.attachments));
  }

  // No transitions on an expired referral — the server refuses them all. The
  // dialog is unreachable from the row now, but a stale open one must not
  // offer a move that 422s either.
  const nextStatuses =
    referral && !referral.isExpired ? (RECIPIENT_NEXT[referral.status] ?? []) : [];
  const billed = status === "completed" && referral?.cashDue === true;
  // The server refuses to close a referral with nothing to show for it.
  const needsResult = status === "completed" && resultSummary.trim() === "";
  const blocked = needsResult || (billed && !cashReceived);
  // Sent only when they changed: any attachments — an empty list too — stamp the
  // referral as answered, and «تم الاستلام» alone is not an answer.
  const filesChanged =
    referral !== null && JSON.stringify(files) !== JSON.stringify(readAttachments(referral.attachments));
  const resultChanged = resultSummary.trim() !== (referral?.resultSummary ?? "").trim();

  return (
    <FormDialog
      open={referral !== null}
      title="الرد على الإحالة"
      description={referral ? `${referral.patientName} — ${referral.title}` : undefined}
      onClose={onClose}
      isPending={isPending}
      submitLabel="حفظ الرد"
      submitDisabled={blocked || (status === "" && !resultChanged && !filesChanged)}
      onSubmit={() =>
        onSubmit({
          status: status || undefined,
          resultSummary: resultSummary.trim() || undefined,
          ...(filesChanged ? { attachments: files } : {}),
          ...(billed && cashReceived ? { cashReceived: true } : {}),
        })
      }
    >
      {referral?.description ? (
        <div className="rounded-xl border border-border bg-muted/40 p-3">
          <p className="mb-1 text-xs font-semibold text-muted-foreground">وصف المُحيل</p>
          <p className="whitespace-pre-wrap text-sm text-foreground">{referral.description}</p>
        </div>
      ) : null}
      {referral ? <ClinicalSection kind={referral.kind as ReferralKind} clinical={referral.clinical} /> : null}

      <Field label="الحالة" htmlFor="ref-status">
        <select
          id="ref-status"
          className={fieldClass}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">— دون تغيير —</option>
          {nextStatuses.map((key) => (
            <option key={key} value={key}>
              {STAGES.find((s) => s.key === key)?.label ?? key}
            </option>
          ))}
        </select>
      </Field>

      <Field
        label="النتيجة أو الوصف"
        htmlFor="ref-result"
        hint={needsResult ? "مطلوب قبل إنهاء الإحالة" : "ما تم للمريض — صرف العلاج، نتيجة الفحص"}
      >
        <textarea
          id="ref-result"
          className={`${fieldClass} h-28 py-2.5`}
          value={resultSummary}
          onChange={(e) => setResultSummary(e.target.value)}
          maxLength={4000}
        />
      </Field>

      <AttachmentsField files={files} onChange={setFiles} />

      {billed ? (
        <label className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/40 p-3 text-sm text-foreground">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-primary"
            checked={cashReceived}
            onChange={(e) => setCashReceived(e.target.checked)}
          />
          <span>
            تم استلام المبلغ النقدي من المريض
            <span className="mt-0.5 block text-xs text-muted-foreground">
              يُسجَّل كاملاً ديناً للتطبيق بذمتك، وتُضاف حصتك إلى محفظتك ونسبة الإحالة للطبيب المُحيل.
            </span>
          </span>
        </label>
      ) : null}
    </FormDialog>
  );
}

/**
 * Result files, as links.
 *
 * Not a file picker: a referral keeps links, and uploads go to the patient's
 * file. The stored shape is the one an upload endpoint would produce, so adding
 * a picker later changes no data.
 */
function AttachmentsField({
  files,
  onChange,
}: {
  files: ReferralAttachment[];
  onChange: (files: ReferralAttachment[]) => void;
}) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");

  // Mirrors `safeUrl` closely enough that the button does not offer to add a
  // link the server will refuse. `//evil.example` is the one worth spelling
  // out: it starts with `/` and looks internal, but the browser reads it as
  // protocol-relative and goes off-site.
  const trimmed = url.trim();
  const urlOk =
    !trimmed.includes("\\") &&
    !trimmed.startsWith("//") &&
    (trimmed.startsWith("/") || /^https:\/\/\S+$/i.test(trimmed));

  const canAdd = name.trim() !== "" && trimmed !== "" && urlOk && files.length < 10;

  const add = useCallback(() => {
    if (!canAdd) return;
    onChange([...files, { name: name.trim(), url: trimmed }]);
    setName("");
    setUrl("");
  }, [canAdd, files, name, trimmed, onChange]);

  return (
    <div>
      <p className="mb-1.5 block text-[13px] font-semibold text-foreground">المرفقات</p>

      {files.length > 0 ? (
        <ul className="mb-2 space-y-1.5">
          {files.map((f, i) => (
            <li
              key={`${f.url}-${i}`}
              className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
            >
              <a
                href={f.url}
                target="_blank"
                rel="noopener noreferrer"
                className="truncate text-sm text-primary hover:underline"
              >
                {f.name}
              </a>
              <button
                type="button"
                onClick={() => onChange(files.filter((_, index) => index !== i))}
                className="tap shrink-0 text-xs text-muted-foreground hover:text-destructive"
                aria-label={`إزالة ${f.name}`}
              >
                إزالة
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex gap-2">
        <input
          className={`${fieldClass} flex-1`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="اسم المرفق"
          maxLength={120}
          aria-label="اسم المرفق"
        />
        <input
          className={`${fieldClass} flex-1`}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://..."
          dir="ltr"
          aria-label="رابط المرفق"
        />
        <button
          type="button"
          onClick={add}
          disabled={!canAdd}
          className="shrink-0 rounded-xl border border-border px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
        >
          إضافة
        </button>
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        رابط يبدأ بـ <bdi>https://</bdi> — حتى 10 مرفقات
      </p>
    </div>
  );
}
