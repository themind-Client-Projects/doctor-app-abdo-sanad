"use client";

import { useMemo, useState } from "react";
import { ClipboardList, FlaskConical, Scan, Send } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { FormDialog } from "@/components/data/form-dialog";
import { PatientFilesPanel } from "@/components/features/clinical/patient-files-panel";
import { Pill, type PillTone } from "@/components/data/crud-kit";
import { ResultList, readResults } from "@/components/features/clinical/result-rows";
import { ImageLinks } from "@/components/features/clinical/result-views";
import {
  INCOMING_STAGE_LABELS,
  LAB_SAMPLE_STATUS_LABELS,
  PARTNER_TYPE_LABELS,
  PRESCRIPTION_STATUS_LABELS,
  RADIOLOGY_STATUS_LABELS,
  REFERRAL_STATUS_LABELS,
  labelOf,
} from "@/lib/labels";
import { LoadError } from "@/components/shared/load-error";
import { formatDate, formatNumber } from "@/lib/format";
import {
  PRESCRIPTION_KIND_TITLES,
  readBody,
  summaryOf,
  type PrescriptionKind,
} from "@/server/services/prescription-docs";
import { stageFromSource } from "@/server/services/incoming-rules";

// ─────────────────────────────────────────────────────────────
// ملف المريض — the records attached to a person, each section seeing its own.
//
// Distinct from «الملف الطبي المختصر», which is the summary a treating
// clinician AUTHORS (history, allergies, medications). This is the derived
// half: the prescriptions, lab work, imaging and referrals that already exist
// as rows.
//
// The server decides what comes back — a pharmacy is sent `labs: null`, not an
// empty array — so this file renders what it is given and never has to hold a
// second copy of the rule. A section that is null is not rendered at all; a
// section that is an empty array says so. The difference matters: "you may not
// see this" and "there is nothing here" are not the same sentence.
// ─────────────────────────────────────────────────────────────

type Medication = { name?: string; dose?: string; form?: string };

type PatientFile = {
  patientId: string;
  sections: string[];
  prescriptions:
    | {
        id: string;
        kind: string;
        details: unknown;
        medications: unknown;
        notes: string | null;
        status: string;
        createdAt: string;
        dispensedAt: string | null;
        pharmacistName: string | null;
      }[]
    | null;
  labs:
    | { id: string; sampleType: string; status: string; results: unknown; createdAt: string }[]
    | null;
  radiology:
    | {
        id: string;
        requestType: string;
        status: string;
        report: string | null;
        images: unknown;
        appointmentDate: string | null;
        createdAt: string;
      }[]
    | null;
  referrals:
    | {
        id: string;
        number: string;
        title: string;
        status: string;
        resultSummary: string | null;
        createdAt: string;
        fromPartner: { name: string; type: string } | null;
        toPartner: { name: string; type: string } | null;
      }[]
    | null;
  can: Record<string, boolean>;
};

/** «صُرفت» is a pharmacy's word: a lab or imaging request is told in theirs. */
function documentStatus(kind: string, status: string): string {
  if (status === "cancelled") return "ملغاة";
  if (status === "draft") return "مسودة";
  const stage = kind === "PHARMACY" ? null : stageFromSource("prescription", status);
  return stage ? INCOMING_STAGE_LABELS[stage] : labelOf(PRESCRIPTION_STATUS_LABELS, status);
}

const TONE: Record<string, PillTone> = {
  new: "info",
  received: "info",
  scheduled: "info",
  imaged: "info",
  sent: "info",
  preparing: "warning",
  testing: "warning",
  report_ready: "warning",
  in_progress: "warning",
  in_lab: "info",
  ready: "positive",
  delivered: "positive",
  completed: "positive",
  images_attached: "positive",
  sent_to_doctor: "positive",
  sent_to_patient: "positive",
  returned: "danger",
  cancelled: "danger",
  rejected: "danger",
};

function medicationNames(value: unknown): string {
  if (!Array.isArray(value)) return "—";
  const names = (value as Medication[])
    .map((m) => [m?.name, m?.dose].filter(Boolean).join(" "))
    .filter((n) => n.trim() !== "");
  return names.length > 0 ? names.join(" · ") : "—";
}

/** The tab's name when it holds one kind of request only (#5). */
const REQUEST_TAB_LABEL: Record<string, string> = {
  LAB: "طلبات التحاليل",
  RADIOLOGY: "طلبات الأشعة",
};

export function PatientFileDrawer({
  patientId,
  patientName,
  onClose,
}: {
  patientId: string | null;
  patientName: string;
  onClose: () => void;
}) {
  const open = patientId !== null;
  const { data, isLoading, error, refetch } = useDashboardData<PatientFile>({
    url: patientId ? `/api/patients/${patientId}/file` : "",
    enabled: open,
  });

  const groups = useMemo(() => {
    if (!data) return [];
    const out: { key: string; label: string; icon: LucideIcon; rows: React.ReactNode[] }[] = [];

    if (data.prescriptions) {
      // A lab or radiology centre is sent only requests of its own kind (#5),
      // so the tab says what it holds.
      const kinds = new Set(data.prescriptions.map((p) => p.kind));
      const onlyRequests = data.prescriptions.length > 0 && !kinds.has("PHARMACY") && kinds.size === 1;
      out.push({
        key: "prescriptions",
        label: onlyRequests ? (REQUEST_TAB_LABEL[[...kinds][0]] ?? "الطلبات") : "الوصفات",
        icon: ClipboardList,
        rows: data.prescriptions.map((p) => (
          <Row
            key={p.id}
            title={
              p.kind && p.kind !== "PHARMACY"
                ? `${PRESCRIPTION_KIND_TITLES[p.kind as PrescriptionKind] ?? "طلب"} — ${summaryOf(readBody(p.kind, p.medications, p.details))}`
                : medicationNames(p.medications)
            }
            status={documentStatus(p.kind, p.status)}
            tone={TONE[p.status]}
            date={p.createdAt}
            note={
              p.dispensedAt
                ? `صُرفت ${formatDate(p.dispensedAt)}${p.pharmacistName ? ` — ${p.pharmacistName}` : ""}`
                : (p.notes ?? null)
            }
          />
        )),
      });
    }

    if (data.labs) {
      out.push({
        key: "labs",
        label: "التحاليل",
        icon: FlaskConical,
        rows: data.labs.map((l) => {
          const results = readResults(l.results);
          return (
            <Row
              key={l.id}
              title={l.sampleType}
              status={labelOf(LAB_SAMPLE_STATUS_LABELS, l.status)}
              tone={TONE[l.status]}
              date={l.createdAt}
              note={results.length > 0 ? null : "لا نتيجة بعد"}
            >
              {/* The figures themselves: this counted them and showed none. */}
              {results.length > 0 ? <ResultList value={results} /> : null}
            </Row>
          );
        }),
      });
    }

    if (data.radiology) {
      out.push({
        key: "radiology",
        label: "الأشعة والتقارير",
        icon: Scan,
        rows: data.radiology.map((r) => (
          <Row
            key={r.id}
            title={r.requestType}
            status={labelOf(RADIOLOGY_STATUS_LABELS, r.status)}
            tone={TONE[r.status]}
            date={r.createdAt}
            note={r.report?.trim() || "لا تقرير بعد"}
          >
            <ImageLinks images={r.images} />
          </Row>
        )),
      });
    }

    if (data.referrals) {
      out.push({
        key: "referrals",
        label: "الإحالات",
        icon: Send,
        rows: data.referrals.map((r) => (
          <Row
            key={r.id}
            title={r.title}
            status={labelOf(REFERRAL_STATUS_LABELS, r.status)}
            tone={TONE[r.status]}
            date={r.createdAt}
            note={[
              r.number,
              r.fromPartner
                ? `من ${r.fromPartner.name} (${labelOf(PARTNER_TYPE_LABELS, r.fromPartner.type)})`
                : null,
              r.toPartner ? `إلى ${r.toPartner.name}` : null,
              r.resultSummary,
            ]
              .filter(Boolean)
              .join(" · ")}
          />
        )),
      });
    }

    return out;
  }, [data]);

  const [tab, setTab] = useState<string | null>(null);
  const active = groups.find((g) => g.key === tab) ?? groups[0] ?? null;

  return (
    <FormDialog
      open={open}
      title={`ملف المريض — ${patientName}`}
      description="السجلات المرتبطة بهذا المريض، كل قسم يرى ما يخصه"
      readOnly
      onClose={onClose}
      onSubmit={onClose}
    >
      {isLoading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">جارٍ التحميل…</p>
      ) : error ? (
        // Never an empty state on an error: "لا سجلات" would be a claim about
        // this patient that the failed request cannot support.
        <LoadError message="تعذّر فتح الملف" onRetry={() => void refetch()} />
      ) : !data || groups.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          لا توجد سجلات في هذا الملف بعد
        </p>
      ) : (
        <div className="space-y-4">
          <div role="tablist" className="flex flex-wrap gap-1 rounded-xl border border-border bg-card p-1">
            {groups.map((g) => {
              const Icon = g.icon;
              const on = active?.key === g.key;
              return (
                <button
                  key={g.key}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => setTab(g.key)}
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold transition-colors max-md:min-h-11 max-md:min-w-[45%] ${
                    on
                      ? "bg-[hsl(var(--primary))] text-primary-foreground"
                      : "text-muted-foreground hover:bg-muted"
                  }`}
                >
                  <Icon size={13} aria-hidden />
                  {g.label}
                  <span className="tabular-nums opacity-70">({formatNumber(g.rows.length)})</span>
                </button>
              );
            })}
          </div>

          {active && active.rows.length > 0 ? (
            <ul className="space-y-2">{active.rows}</ul>
          ) : (
            <p className="py-6 text-center text-sm text-muted-foreground">
              لا توجد سجلات في «{active?.label}» لهذا المريض
            </p>
          )}
        </div>
      )}

      {/* #30 — the files in this record, and the doctor's upload. */}
      {patientId && data ? <PatientFilesPanel patientId={patientId} canUpload={Boolean(data.can?.uploadFile)} /> : null}
    </FormDialog>
  );
}

/* -------------------------------------------------------------------------- */

function Row({
  title,
  status,
  tone,
  date,
  note,
  children,
}: {
  title: string;
  status: string;
  tone?: PillTone;
  date: string;
  note?: string | null;
  children?: React.ReactNode;
}) {
  return (
    <li className="rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 max-md:basis-full">
          <p className="text-sm font-medium text-foreground md:truncate">{title}</p>
          {note ? (
            <p className="mt-0.5 whitespace-pre-line text-xs text-muted-foreground">{note}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Pill tone={tone ?? "neutral"}>{status}</Pill>
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {formatDate(date)}
          </span>
        </div>
      </div>
      {children ? <div className="mt-2">{children}</div> : null}
    </li>
  );
}
