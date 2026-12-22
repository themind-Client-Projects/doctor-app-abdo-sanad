"use client";

import { useCallback, useMemo, useState } from "react";
import { Pill as PillIcon, Plus, Trash2 } from "lucide-react";
import { useAllRows } from "@/hooks/use-all-rows";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill, type PillTone } from "@/components/data/crud-kit";
import { SearchableSelect } from "@/components/data/searchable-select";
import { ShareWhatsAppButton } from "@/components/features/prescriptions/share-buttons";
import { LineListField } from "@/components/data/line-list-field";
import { INCOMING_STAGE_LABELS, labelOf } from "@/lib/labels";
import { formatDateTime } from "@/lib/format";
import { MEDICATION_FORM_LABELS, RADIOLOGY_EXAM_LABELS } from "@/server/services/referral-forms";
import {
  FIELD_SERVICE_REQUESTS,
  FIELD_SERVICE_REQUEST_LABELS,
  PRESCRIPTION_KINDS,
  PRESCRIPTION_KIND_LABELS,
  ROUTES_FOR,
  ROUTE_LABELS,
  readBody,
  summaryOf,
  type PrescriptionKind,
  type PrescriptionRoute,
} from "@/server/services/prescription-docs";

// ─────────────────────────────────────────────────────────────
// خانة الوصفات (لوحة الطبيب) — owner's answers #17–#25.
//
// The table is #17 to the column: اسم المريض · نوع الوصفة · الجهة المُرسَل
// إليها · التاريخ · الحالة, with «عرض / طباعة» at the end of every row.
//
// The form is #20: one form whose body changes with the choice of صيدلية ·
// مختبر · أشعة · طبيب · أخرى, carrying #21's fields for each. #18's three
// buttons close it — «حفظ كمسودة · طباعة الوصفة · إرسال الوصفة» — and #25 holds
// after sending: no edits, a cancel only until the recipient presses «استلمت».
//
// Where it goes is chosen per kind (#23, #24): a named section, «توجيه عام عبر
// التطبيق» for the call centre to route, the patient's own choice of pharmacy,
// or — for a referral letter or «أخرى» — a paper for the patient only.
// ─────────────────────────────────────────────────────────────

type Doc = {
  id: string;
  kind: PrescriptionKind;
  status: string;
  medications: unknown;
  details: unknown;
  notes: string | null;
  routeVia: PrescriptionRoute | null;
  plannedRecipientId: string | null;
  patientId: string;
  createdAt: string;
  sentAt: string | null;
  patient: { id: string; name: string | null; phone: string | null } | null;
  order: { patientName: string } | null;
  recipient: { id: string; name: string | null } | null;
  wantsDelivery: boolean;
  progress: { state: string; rejectReason: string | null; cancellable: boolean } | null;
};

type MyPatient = { id: string; name: string | null; phone: string | null };
type Recipient = { id: string; name: string; area: string | null; inComplex: boolean };

const STATE_TONE: Record<string, PillTone> = {
  draft: "neutral",
  cancelled: "danger",
  rejected: "danger",
  awaiting: "info",
  new: "info",
  received: "warning",
  prepared: "positive",
  sent: "positive",
  handled: "positive",
  ordered: "positive",
  returned: "danger",
};

/** What the call centre or the pharmacy made of it, beyond the five stages. */
const OUTCOME: Record<string, string> = {
  handled: "رتّبه مركز الاتصال",
  ordered: "أصبح طلب خدمة",
  returned: "مُرتجعة",
};

function stateLabel(d: Doc): string {
  const state = d.progress?.state ?? "awaiting";
  if (state === "draft") return "مسودة";
  if (state === "cancelled") return "ملغاة";
  if (state === "awaiting") {
    return d.routeVia === "CALL_CENTRE"
      ? "لدى مركز الاتصال"
      : d.routeVia === "PATIENT"
        ? "بانتظار اختيار المريض"
        : "مُرسلة للمريض";
  }
  return OUTCOME[state] ?? labelOf(INCOMING_STAGE_LABELS, state);
}

/** «الجهة المُرسَل إليها» — the section, or how the document travels instead. */
function recipientLabel(d: Doc): string {
  if (d.recipient?.name) return d.recipient.name;
  if (d.kind === "DOCTOR") {
    const body = readBody(d.kind, d.medications, d.details);
    if (body.kind === "DOCTOR" && body.details.targetName) return body.details.targetName;
  }
  return d.routeVia ? ROUTE_LABELS[d.routeVia] : "—";
}

const patientName = (d: Doc) => d.order?.patientName ?? d.patient?.name ?? "مريض غير متاح";

/** Opened synchronously from the click, so the browser treats it as the user's. */
const printUrl = (id: string) => `/prescriptions/${id}/print`;

export function DoctorDocuments({ openNew }: { openNew: boolean }) {
  // Every row: the search and filters run here, and only saw the newest hundred.
  const { data, isLoading, error, refetch, complete } = useAllRows<Doc>({
    url: "/api/prescriptions",
    refreshInterval: 30_000,
  });
  const refresh = useCallback(() => void refetch(), [refetch]);

  const [editing, setEditing] = useState<Doc | "new" | null>(openNew ? "new" : null);

  const { mutate: cancel, isPending: cancelling } = useMutation(
    async (id: string) => apiFetch(`/api/prescriptions/${id}/cancel`, { method: "POST", body: "{}" }),
    {
      successMessage: "أُلغي الطلب",
      onSuccess: () => {
        setWithdrawing(null);
        refresh();
      },
    }
  );
  const [withdrawing, setWithdrawing] = useState<Doc | null>(null);
  const { mutate: discard, isPending: discarding } = useMutation(
    async (id: string) => apiFetch(`/api/prescriptions/${id}`, { method: "DELETE" }),
    {
      successMessage: "حُذفت المسودة",
      onSuccess: () => {
        setDiscardOf(null);
        refresh();
      },
    }
  );
  const [discardOf, setDiscardOf] = useState<Doc | null>(null);

  const columns: Column<Doc>[] = useMemo(
    () => [
      {
        key: "patient",
        header: "اسم المريض",
        render: (d) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{patientName(d)}</p>
            <p className="truncate text-xs text-muted-foreground">
              {summaryOf(readBody(d.kind, d.medications, d.details))}
            </p>
          </div>
        ),
        sortValue: (d) => patientName(d),
      },
      {
        key: "kind",
        header: "نوع الوصفة",
        render: (d) => <span className="text-foreground">{PRESCRIPTION_KIND_LABELS[d.kind] ?? d.kind}</span>,
        sortValue: (d) => d.kind,
      },
      {
        key: "recipient",
        header: "الجهة المُرسَل إليها",
        render: (d) => <span className="text-sm text-foreground">{recipientLabel(d)}</span>,
        sortValue: (d) => recipientLabel(d),
      },
      {
        key: "date",
        header: "التاريخ",
        render: (d) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {formatDateTime(d.sentAt ?? d.createdAt)}
          </span>
        ),
        sortValue: (d) => new Date(d.sentAt ?? d.createdAt).getTime(),
      },
      {
        key: "status",
        header: "الحالة",
        render: (d) => (
          <div className="space-y-1">
            <Pill tone={STATE_TONE[d.progress?.state ?? "awaiting"] ?? "neutral"}>{stateLabel(d)}</Pill>
            {d.progress?.rejectReason ? (
              <p className="text-xs text-muted-foreground">{d.progress.rejectReason}</p>
            ) : null}
          </div>
        ),
      },
    ],
    []
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="الوصفات"
        subtitle="وصفات الصيدلية وطلبات التحاليل والأشعة والإحالات — من نموذج واحد"
        icon={PillIcon}
        action={{ label: "وصفة جديدة", onClick: () => setEditing("new") }}
      />

      <DataTable
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        isPartial={!isLoading && !complete}
        searchable={(d) =>
          `${patientName(d)} ${d.patient?.phone ?? ""} ${PRESCRIPTION_KIND_LABELS[d.kind]} ${recipientLabel(d)} ${summaryOf(
            readBody(d.kind, d.medications, d.details)
          )}`
        }
        searchPlaceholder="بحث بالمريض أو الهاتف أو الدواء أو الجهة..."
        filters={[
          {
            key: "kind",
            label: "كل الأنواع",
            options: PRESCRIPTION_KINDS.map((k) => ({ value: k, label: PRESCRIPTION_KIND_LABELS[k] })),
            match: (d, v) => d.kind === v,
          },
          {
            key: "state",
            label: "كل الحالات",
            // The states present, by the label the column shows.
            options: [...new Set((data ?? []).map(stateLabel))].map((s) => ({ value: s, label: s })),
            match: (d, v) => stateLabel(d) === v,
          },
        ]}
        emptyMessage="لم تكتب وصفات بعد"
        actions={(d) => (
          <div className="flex items-center justify-end gap-1.5">
            {d.status === "draft" ? (
              <>
                <button
                  type="button"
                  onClick={() => setEditing(d)}
                  className="whitespace-nowrap rounded-lg bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/20"
                >
                  إكمال
                </button>
                <button
                  type="button"
                  onClick={() => setDiscardOf(d)}
                  disabled={discarding}
                  aria-label={`حذف مسودة ${patientName(d)}`}
                  className="rounded-lg border border-border p-1.5 text-muted-foreground hover:bg-accent disabled:opacity-50"
                >
                  <Trash2 size={14} />
                </button>
              </>
            ) : null}
            {/* «عرض / طباعة» — #17, at the end of every row. */}
            <a
              href={printUrl(d.id)}
              target="_blank"
              rel="noopener"
              className="whitespace-nowrap rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
            >
              عرض / طباعة
            </a>
            {/* #29 — to the patient's WhatsApp, as a link that opens without signing in. */}
            {d.status !== "draft" && d.status !== "cancelled" ? <ShareWhatsAppButton prescriptionId={d.id} compact /> : null}
            {d.progress?.cancellable ? (
              <button
                type="button"
                onClick={() => setWithdrawing(d)}
                disabled={cancelling}
                className="whitespace-nowrap rounded-lg border border-red-500/40 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400"
              >
                إلغاء
              </button>
            ) : null}
          </div>
        )}
      />

      <FormDialog
        open={withdrawing !== null}
        title="إلغاء الطلب"
        description={
          withdrawing
            ? `${patientName(withdrawing)} — يصل المريضَ إشعار بالإلغاء${
                withdrawing.progress?.state === "ordered" || withdrawing.wantsDelivery ? "، ويُلغى طلب الخدمة المرتبط به إن وُجد" : ""
              }. لا يمكن التراجع.`
            : undefined
        }
        submitLabel="إلغاء الطلب"
        submitTone="danger"
        isPending={cancelling}
        onClose={() => setWithdrawing(null)}
        onSubmit={() => void (withdrawing && cancel(withdrawing.id))}
      />
      <FormDialog
        open={discardOf !== null}
        title="حذف المسودة"
        description={discardOf ? `${patientName(discardOf)} — ${PRESCRIPTION_KIND_LABELS[discardOf.kind]}. لا يمكن استرجاعها.` : undefined}
        submitLabel="حذف"
        submitTone="danger"
        isPending={discarding}
        onClose={() => setDiscardOf(null)}
        onSubmit={() => void (discardOf && discard(discardOf.id))}
      />
      {editing ? (
        <DocumentDialog
          key={editing === "new" ? "new" : editing.id}
          draft={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/* ------------------------------- the form --------------------------------- */

type Med = { name: string; dose: string; form: string; route: string; duration: string };
type Exam = { exam: string; region: string };

const BLANK_MED: Med = { name: "", dose: "", form: "", route: "", duration: "" };
const blankMed = (m: Med) => Object.values(m).every((v) => !v.trim());
const BLANK_EXAM: Exam = { exam: "", region: "" };

/**
 * «قائمة اختيار التحاليل المطلوبة» (#21) — the common panels as one-tap
 * choices, with a free line for anything else. The owner did not supply the
 * list; this one is the routine outpatient set and is only a shortcut — any
 * test can still be typed.
 */
const COMMON_TESTS = [
  "CBC — تحليل دم شامل",
  "FBS — سكر صائم",
  "HbA1c — السكر التراكمي",
  "Lipid profile — الدهون",
  "Urea & Creatinine — وظائف الكلى",
  "LFT — وظائف الكبد",
  "TSH — الغدة الدرقية",
  "Vitamin D",
  "CRP",
  "ESR",
  "Ferritin",
  "GUE — تحليل البول",
];

/** The owner's twelve specialties (#50), offered as suggestions. */
const SPECIALTIES = [
  "طب عام",
  "باطنية وقلبية",
  "أطفال",
  "نسائية وتوليد",
  "جراحة عامة",
  "عظام ومفاصل",
  "عيون",
  "أنف وأذن وحنجرة",
  "جلدية وتجميل",
  "أسنان",
  "بولية",
  "نفسية وعصبية",
];

function DocumentDialog({ draft, onClose, onDone }: { draft: Doc | null; onClose: () => void; onDone: () => void }) {
  const initial = draft ? readBody(draft.kind, draft.medications, draft.details) : null;

  const [patientId, setPatientId] = useState(draft?.patientId ?? "");
  const [kind, setKind] = useState<PrescriptionKind>(draft?.kind ?? "PHARMACY");
  const [meds, setMeds] = useState<Med[]>(
    initial?.kind === "PHARMACY" && initial.medications.length
      ? initial.medications.map((m) => ({
          name: m.name,
          dose: m.dose ?? "",
          form: m.form ?? "",
          route: m.route ?? "",
          duration: m.duration ?? "",
        }))
      : [{ ...BLANK_MED }]
  );
  const [tests, setTests] = useState<string[]>(initial?.kind === "LAB" ? initial.details.tests : []);
  const [exams, setExams] = useState<Exam[]>(
    initial?.kind === "RADIOLOGY" && initial.details.exams.length
      ? initial.details.exams.map((e) => ({ exam: e.exam, region: e.region ?? "" }))
      : [{ ...BLANK_EXAM }]
  );
  const [clinicalNotes, setClinicalNotes] = useState(
    initial?.kind === "LAB" || initial?.kind === "RADIOLOGY" ? (initial.details.clinicalNotes ?? "") : ""
  );
  const [specialty, setSpecialty] = useState(initial?.kind === "DOCTOR" ? (initial.details.specialty ?? "") : "");
  const [targetName, setTargetName] = useState(initial?.kind === "DOCTOR" ? (initial.details.targetName ?? "") : "");
  const [reason, setReason] = useState(initial?.kind === "DOCTOR" ? (initial.details.reason ?? "") : "");
  const [title, setTitle] = useState(initial?.kind === "OTHER" ? (initial.details.title ?? "") : "");
  const [instructions, setInstructions] = useState(
    initial?.kind === "OTHER" ? (initial.details.instructions ?? "") : ""
  );
  // #31 — a field service for the call centre to dispatch.
  const [service, setService] = useState<string>(
    initial?.kind === "OTHER" ? ((initial.details as { service?: string }).service ?? "") : ""
  );
  const [notes, setNotes] = useState(draft?.notes ?? "");
  const [via, setVia] = useState<PrescriptionRoute | "">(draft?.routeVia ?? "");
  const [recipientId, setRecipientId] = useState(draft?.plannedRecipientId ?? "");

  const routes = ROUTES_FOR[kind];
  const route: PrescriptionRoute | "" = via && routes.includes(via) ? via : "";

  const { data: patients, isLoading: patientsLoading, error: patientsError } = useDashboardData<MyPatient[]>({
    url: "/api/dashboard/patients",
  });
  const { data: recipients, isLoading: recipientsLoading, error: recipientsError } = useDashboardData<Recipient[]>({
    url: "/api/prescriptions/recipients",
    params: { kind },
    enabled: routes.includes("DIRECT"),
  });

  const patientOptions = useMemo(
    () => (patients ?? []).map((p) => ({ value: p.id, label: p.name ?? "مريض بلا اسم", hint: p.phone ?? undefined })),
    [patients]
  );
  const recipientOptions = useMemo(
    () =>
      (recipients ?? []).map((r) => ({
        value: r.id,
        label: r.name,
        hint: [r.inComplex ? "داخل مجمعك" : null, r.area].filter(Boolean).join(" — ") || undefined,
      })),
    [recipients]
  );

  /** Only what was filled in — blank rows are the form's, not the doctor's. */
  const payload = (status: "draft" | "new") => {
    const base = {
      patientId,
      kind,
      status,
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      ...(route ? { route: { via: route, ...(route === "DIRECT" && recipientId ? { recipientId } : {}) } } : {}),
    };
    switch (kind) {
      case "PHARMACY":
        return {
          ...base,
          medications: meds
            .filter((m) => !blankMed(m))
            .map((m) => ({
              name: m.name.trim(),
              ...(m.dose.trim() ? { dose: m.dose.trim() } : {}),
              ...(m.form ? { form: m.form } : {}),
              ...(m.route.trim() ? { route: m.route.trim() } : {}),
              ...(m.duration.trim() ? { duration: m.duration.trim() } : {}),
            })),
        };
      case "LAB":
        return { ...base, details: { tests, ...(clinicalNotes.trim() ? { clinicalNotes: clinicalNotes.trim() } : {}) } };
      case "RADIOLOGY":
        return {
          ...base,
          details: {
            exams: exams.filter((e) => e.exam).map((e) => ({ exam: e.exam, ...(e.region.trim() ? { region: e.region.trim() } : {}) })),
            ...(clinicalNotes.trim() ? { clinicalNotes: clinicalNotes.trim() } : {}),
          },
        };
      case "DOCTOR":
        return {
          ...base,
          details: Object.fromEntries(
            Object.entries({ specialty, targetName, reason }).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()])
          ),
        };
      case "OTHER":
        return {
          ...base,
          details: Object.fromEntries(
            Object.entries({ title, instructions, service }).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()])
          ),
        };
    }
  };

  /** #22's minimum, mirrored so «إرسال» is not offered on what the server refuses. */
  const items = (() => {
    switch (kind) {
      case "PHARMACY":
        // #22 — a medicine needs its name; the dose is optional.
        return meds.filter((m) => m.name.trim()).length;
      case "LAB":
        return tests.length;
      case "RADIOLOGY":
        return exams.filter((e) => e.exam).length;
      case "DOCTOR":
        return [specialty, targetName, reason].filter((v) => v.trim()).length;
      case "OTHER":
        return [title, instructions].filter((v) => v.trim()).length;
    }
  })();
  // A half-filled row is said, never dropped: a medicine with a duration and no
  // name, or a region with no exam chosen, vanished from what was sent.
  const incomplete =
    kind === "PHARMACY" && meds.some((m) => !blankMed(m) && !m.name.trim())
      ? "اكتب اسم الدواء في كل سطر بدأت تعبئته، أو احذف السطر"
      : kind === "RADIOLOGY" && exams.some((e) => e.region.trim() && !e.exam)
        ? "اختر نوع الفحص لكل منطقة كتبتها، أو احذف السطر"
        : null;
  const routeChosen = route !== "" && (route !== "DIRECT" || recipientId !== "");
  const canSend = patientId !== "" && items > 0 && !incomplete && routeChosen;
  const canSave = patientId !== "" && !incomplete;

  /** Writes the document — a new one by POST, a draft by PUT — and returns its id. */
  const write = async (status: "draft" | "new") => {
    const body = JSON.stringify(payload(status));
    const saved = draft
      ? await apiFetch<{ id: string }>(`/api/prescriptions/${draft.id}`, { method: "PUT", body })
      : await apiFetch<{ id: string }>("/api/prescriptions", { method: "POST", body });
    return saved.id;
  };

  const { mutate: send, isPending: sending } = useMutation(async () => write("new"), {
    successMessage: "أُرسلت الوصفة",
    onSuccess: onDone,
  });
  const { mutate: save, isPending: saving } = useMutation(async () => write("draft"), {
    successMessage: "حُفظت كمسودة",
    onSuccess: onDone,
  });
  // «طباعة الوصفة» prints what is on screen: it saves the draft first, so the
  // sheet shows exactly this. The tab is opened inside the click, before the
  // save, so the browser does not treat it as an unrequested pop-up.
  const { mutate: printDraft, isPending: printing } = useMutation(
    async (tab: Window | null) => {
      try {
        const id = await write("draft");
        if (tab) tab.location.href = printUrl(id);
        return id;
      } catch (error) {
        // A refused save leaves no sheet to print — not an empty tab behind.
        tab?.close();
        throw error;
      }
    },
    { successMessage: "حُفظت كمسودة — افتح الطباعة من النافذة الجديدة", onSuccess: onDone }
  );
  const busy = sending || saving || printing;

  const smallBtn =
    "flex h-11 items-center justify-center rounded-xl border border-border px-3 text-sm font-semibold text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60";

  return (
    <FormDialog
      open
      title={draft ? "إكمال المسودة" : "وصفة جديدة"}
      description="نموذج واحد لكل الأنواع — صالحة ٣٠ يوماً من تاريخ الإرسال"
      onClose={onClose}
      onSubmit={() => void send()}
      isPending={sending}
      submitDisabled={!canSend || busy}
      submitLabel="إرسال الوصفة"
      extraActions={
        <>
          <button type="button" className={smallBtn} disabled={!canSave || busy} onClick={() => void save()}>
            حفظ كمسودة
          </button>
          <button
            type="button"
            className={smallBtn}
            disabled={!canSave || busy}
            onClick={() => void printDraft(window.open("about:blank", "_blank"))}
          >
            طباعة
          </button>
        </>
      }
    >
      <Field label="المريض" htmlFor="doc-patient" hint="من مرضاك — حجز أو موعد أو إحالة معك">
        <SearchableSelect
          id="doc-patient"
          value={patientId}
          options={patientOptions}
          onChange={setPatientId}
          placeholder={patientsLoading ? "جارِ التحميل..." : "— اختر مريضاً —"}
          searchPlaceholder="ابحث بالاسم أو الهاتف..."
          emptyMessage={patientsError ? "تعذّر تحميل مرضاك — حدّث الصفحة" : "لا مرضى مرتبطين بك بعد"}
          disabled={patientsLoading}
        />
      </Field>

      <fieldset>
        <legend className="mb-1.5 text-[13px] font-semibold text-foreground">نوع الطلب</legend>
        <div role="radiogroup" className="flex flex-wrap gap-1.5">
          {PRESCRIPTION_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              onClick={() => {
                setKind(k);
                setRecipientId("");
              }}
              className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
                kind === k
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border text-foreground hover:bg-accent"
              }`}
            >
              {PRESCRIPTION_KIND_LABELS[k]}
            </button>
          ))}
        </div>
      </fieldset>

      {kind === "PHARMACY" ? <MedicineRows value={meds} onChange={setMeds} /> : null}

      {kind === "LAB" ? (
        <>
          <fieldset>
            <legend className="mb-1.5 text-[13px] font-semibold text-foreground">التحاليل المطلوبة</legend>
            <div className="flex flex-wrap gap-1.5">
              {COMMON_TESTS.map((t) => {
                const on = tests.includes(t);
                return (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setTests(on ? tests.filter((x) => x !== t) : [...tests, t])}
                    className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                      on ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:bg-accent"
                    }`}
                  >
                    {t}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <LineListField
            id="doc-lab-other"
            label="تحاليل أخرى"
            hint="تحليل في كل سطر"
            items={tests.filter((t) => !COMMON_TESTS.includes(t))}
            onChange={(other) => setTests([...tests.filter((t) => COMMON_TESTS.includes(t)), ...other])}
          />
        </>
      ) : null}

      {kind === "RADIOLOGY" ? (
        <div className="space-y-2">
          <p className="text-[13px] font-semibold text-foreground">الفحوصات والمنطقة المطلوب تصويرها</p>
          {exams.map((e, i) => (
            <div key={i} className="flex gap-2">
              <select
                aria-label={`نوع الفحص ${i + 1}`}
                className={`${fieldClass} flex-1`}
                value={e.exam}
                onChange={(ev) => setExams(exams.map((x, j) => (j === i ? { ...x, exam: ev.target.value } : x)))}
              >
                <option value="">— نوع الفحص —</option>
                {Object.entries(RADIOLOGY_EXAM_LABELS).map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
              <input
                aria-label={`المنطقة ${i + 1}`}
                className={`${fieldClass} flex-1`}
                placeholder="المنطقة — مثال: الركبة اليسرى"
                value={e.region}
                maxLength={160}
                onChange={(ev) => setExams(exams.map((x, j) => (j === i ? { ...x, region: ev.target.value } : x)))}
              />
              {exams.length > 1 ? (
                <button
                  type="button"
                  aria-label={`حذف الفحص ${i + 1}`}
                  onClick={() => setExams(exams.filter((_, j) => j !== i))}
                  className="rounded-lg border border-border px-2 text-muted-foreground hover:bg-accent"
                >
                  <Trash2 size={14} />
                </button>
              ) : null}
            </div>
          ))}
          <button
            type="button"
            onClick={() => setExams([...exams, { ...BLANK_EXAM }])}
            className="flex items-center gap-1 text-xs font-medium text-primary hover:underline"
          >
            <Plus size={14} /> فحص آخر
          </button>
        </div>
      ) : null}

      {kind === "LAB" || kind === "RADIOLOGY" ? (
        <Field label="ملاحظات سريرية" htmlFor="doc-clinical" hint="اختياري">
          <textarea
            id="doc-clinical"
            className={`${fieldClass} h-20 py-2.5`}
            value={clinicalNotes}
            maxLength={1000}
            onChange={(e) => setClinicalNotes(e.target.value)}
          />
        </Field>
      ) : null}

      {kind === "DOCTOR" ? (
        <>
          <Field label="الاختصاص المطلوب" htmlFor="doc-specialty">
            <input
              id="doc-specialty"
              list="doc-specialties"
              className={fieldClass}
              value={specialty}
              maxLength={120}
              onChange={(e) => setSpecialty(e.target.value)}
            />
            <datalist id="doc-specialties">
              {SPECIALTIES.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </Field>
          <Field label="اسم الطبيب / المركز" htmlFor="doc-target" hint="اختياري">
            <input
              id="doc-target"
              className={fieldClass}
              value={targetName}
              maxLength={160}
              onChange={(e) => setTargetName(e.target.value)}
            />
          </Field>
          <Field label="سبب الإحالة والملخص الطبي" htmlFor="doc-reason">
            <textarea
              id="doc-reason"
              className={`${fieldClass} h-24 py-2.5`}
              value={reason}
              maxLength={2000}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
        </>
      ) : null}

      {kind === "OTHER" ? (
        <>
          <Field label="عنوان الطلب" htmlFor="doc-title" hint="مثال: جلسة علاج طبيعي، تضميد، سحب دم">
            <input id="doc-title" className={fieldClass} value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field
            label="خدمة ميدانية عبر التطبيق"
            htmlFor="doc-service"
            hint="اختياري — يرسلها مركز الاتصال لأقرب كادر ميداني (اختر «توجيه عام عبر التطبيق» أدناه)"
          >
            <select id="doc-service" className={fieldClass} value={service} onChange={(e) => setService(e.target.value)}>
              <option value="">— لا شيء —</option>
              {FIELD_SERVICE_REQUESTS.map((k) => (
                <option key={k} value={k}>
                  {FIELD_SERVICE_REQUEST_LABELS[k]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="التوجيه أو الإجراء المطلوب" htmlFor="doc-instructions">
            <textarea
              id="doc-instructions"
              className={`${fieldClass} h-24 py-2.5`}
              value={instructions}
              maxLength={2000}
              onChange={(e) => setInstructions(e.target.value)}
            />
          </Field>
        </>
      ) : null}

      {incomplete ? (
        <p role="alert" className="text-xs text-destructive">
          {incomplete}
        </p>
      ) : null}

      <Field label="ملاحظات" htmlFor="doc-notes" hint="اختياري — تُطبع على الوصفة">
        <textarea
          id="doc-notes"
          className={`${fieldClass} h-16 py-2.5`}
          value={notes}
          maxLength={1000}
          onChange={(e) => setNotes(e.target.value)}
        />
      </Field>

      <fieldset className="space-y-2 rounded-xl border border-border p-3">
        <legend className="px-1 text-[13px] font-semibold text-foreground">الإرسال إلى</legend>
        {routes.map((r) => (
          <label key={r} className="flex items-center gap-2 text-sm text-foreground">
            <input
              type="radio"
              name="doc-route"
              className="h-4 w-4 accent-primary"
              checked={route === r}
              onChange={() => setVia(r)}
            />
            {r === "DIRECT" ? (kind === "PHARMACY" ? "صيدلية محددة" : "قسم داخل مجمعك") : ROUTE_LABELS[r]}
          </label>
        ))}
        {route === "DIRECT" ? (
          <SearchableSelect
            id="doc-recipient"
            value={recipientId}
            options={recipientOptions}
            onChange={setRecipientId}
            placeholder={recipientsLoading ? "جارِ التحميل..." : "— اختر الجهة —"}
            searchPlaceholder="ابحث بالاسم..."
            emptyMessage={recipientsError ? "تعذّر تحميل الجهات — حدّث الصفحة" : kind === "PHARMACY" ? "لا صيدليات متاحة" : "لا يوجد هذا القسم في مجمعك — استخدم التوجيه العام"}
            disabled={recipientsLoading}
          />
        ) : null}
      </fieldset>
    </FormDialog>
  );
}

/**
 * The medicine table, with #22's looseness: a row needs a name, and nothing
 * else (the owner's ruling, 2026-12-19). Formerly the dose stayed because a doseless prescription once reached a
 * pharmacy and had to be phoned back to the doctor.
 */
function MedicineRows({ value, onChange }: { value: Med[]; onChange: (next: Med[]) => void }) {
  const set = (i: number, patch: Partial<Med>) => onChange(value.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  return (
    <div className="space-y-3">
      <p className="text-[13px] font-semibold text-foreground">الأدوية</p>
      {value.map((m, i) => (
        <div key={i} className="space-y-2 rounded-xl border border-border p-3">
          <div className="flex gap-2">
            <input
              aria-label={`اسم الدواء ${i + 1}`}
              className={`${fieldClass} flex-[2]`}
              placeholder="اسم الدواء والتركيز *"
              value={m.name}
              maxLength={160}
              onChange={(e) => set(i, { name: e.target.value })}
            />
            <input
              aria-label={`الجرعة ${i + 1}`}
              className={`${fieldClass} flex-1`}
              placeholder="الجرعة (اختياري)"
              value={m.dose}
              maxLength={80}
              onChange={(e) => set(i, { dose: e.target.value })}
            />
          </div>
          <div className="flex gap-2">
            <select
              aria-label={`الشكل ${i + 1}`}
              className={`${fieldClass} flex-1`}
              value={m.form}
              onChange={(e) => set(i, { form: e.target.value })}
            >
              <option value="">الشكل — اختياري</option>
              {Object.entries(MEDICATION_FORM_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <input
              aria-label={`طريقة الإعطاء ${i + 1}`}
              className={`${fieldClass} flex-1`}
              placeholder="طريقة الإعطاء"
              value={m.route}
              maxLength={120}
              onChange={(e) => set(i, { route: e.target.value })}
            />
            <input
              aria-label={`المدة ${i + 1}`}
              className={`${fieldClass} flex-1`}
              placeholder="المدة"
              value={m.duration}
              maxLength={80}
              onChange={(e) => set(i, { duration: e.target.value })}
            />
          </div>
          {value.length > 1 ? (
            <button
              type="button"
              onClick={() => onChange(value.filter((_, j) => j !== i))}
              className="text-xs text-muted-foreground hover:text-destructive"
            >
              حذف الدواء
            </button>
          ) : null}
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...value, { ...BLANK_MED }])}
        className="flex items-center gap-1 text-xs font-medium text-primary hover:underline"
      >
        <Plus size={14} /> دواء آخر
      </button>
    </div>
  );
}
