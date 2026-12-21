"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  FileHeart,
  FlaskConical,
  Heart,
  History,
  Pill as PillIcon,
  ScanLine,
  Search,
  Stethoscope,
  type LucideIcon,
} from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { PageHeader, Pill } from "@/components/data/crud-kit";
import { PhoneLink } from "@/components/features/clinical/patient-cell";
import { MedicationList, readMedications } from "@/components/features/clinical/medication-rows";
import { ResultList, readResults } from "@/components/features/clinical/result-rows";
import { ImageLinks } from "@/components/features/clinical/result-views";
import { LoadError } from "@/components/shared/load-error";
import { LAB_SAMPLE_STATUS_LABELS, PRESCRIPTION_STATUS_LABELS, RADIOLOGY_STATUS_LABELS, labelOf } from "@/lib/labels";
import { publicPhone } from "@/lib/phone";
import { formatDate } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// الملف الطبي المختصر (req L409-419) — 8 عناصر
//
// Opened mid-call, so three things must hold: any patient is found, by the
// name or the number the caller gives; what is on file reads as words; and a
// file that failed to load never says there is nothing in it — «لا حساسية» and
// «تعذّر التحميل» are not the same answer.
//
// Read-only by design: the treating doctor and the nurse write it from «مرضاي».
// `?patient=<id>` opens one directly.
// ─────────────────────────────────────────────────────────────

type Patient = { id: string; name: string | null; phone: string | null };

type MedicalRecord = {
  patient: Patient;
  hasRecord: boolean;
  medicalHistory: string | null;
  chronicDiseases: unknown;
  allergies: unknown;
  currentMedications: unknown;
  latestLabResults: { id: string; sampleType: string; results: unknown; status: string; createdAt: string }[];
  latestRadiology: { id: string; requestType: string; report: string | null; images: unknown; status: string; createdAt: string }[];
  previousPrescriptions: {
    id: string;
    medications: unknown;
    notes: string | null;
    status: string;
    createdAt: string;
    doctorName: string | null;
  }[];
  treatingDoctorName: string | null;
  updatedAt: string | null;
};

/** A Json column written as lines of text; anything else is left out. */
const linesOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "") : typeof value === "string" && value.trim() ? [value] : [];

export default function MedicalPage() {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [patientId, setPatientId] = useState<string | null>(null);

  // After the first render: the server knows no URL here.
  useEffect(() => {
    setPatientId(new URLSearchParams(window.location.search).get("patient"));
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const asking = query.length >= 2;
  const found = useDashboardData<Patient[]>({ url: "/api/patients", params: { q: query, limit: "10" }, enabled: asking });
  const { data: record, isLoading, error, refetch } = useDashboardData<MedicalRecord>({
    url: patientId ? `/api/medical-records/${patientId}` : "",
    // Allergies written a minute ago must be on the next caller's file.
    staleTime: 0,
  });

  const open = (id: string) => {
    setPatientId(id);
    setSearch("");
    setQuery("");
    window.history.replaceState(null, "", `?patient=${id}`);
  };

  return (
    <div className="space-y-5">
      <PageHeader title="الملف الطبي المختصر" subtitle="للاطلاع أثناء المكالمة — يكتبه الطبيب المعالج" icon={FileHeart} />

      <div className="relative max-w-md">
        <Search size={16} aria-hidden className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <input
          type="search"
          aria-label="بحث عن مريض"
          placeholder="بحث بالاسم أو رقم الهاتف..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-10 w-full rounded-lg border border-input bg-background pe-4 ps-9 text-sm text-foreground outline-none transition-colors focus:border-[hsl(var(--primary))]"
        />
        {asking && search.trim() !== "" ? (
          <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-border bg-card shadow-lg">
            {found.error ? (
              <p className="px-3 py-2.5 text-xs text-destructive">تعذّر البحث — حاول مرة أخرى</p>
            ) : found.data === null ? (
              <p className="px-3 py-2.5 text-xs text-muted-foreground">جاري البحث...</p>
            ) : found.data.length === 0 ? (
              <p className="px-3 py-2.5 text-xs text-muted-foreground">لا مريض بهذا الاسم أو الرقم</p>
            ) : (
              <ul className="max-h-80 overflow-y-auto">
                {found.data.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => open(p.id)}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-start text-sm transition-colors hover:bg-accent"
                    >
                      <span className="truncate text-foreground">{p.name ?? "بلا اسم"}</span>
                      <span className="shrink-0 text-xs text-muted-foreground" dir="ltr">{publicPhone(p.phone)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>

      {!patientId ? (
        <Note>ابحث عن مريض لعرض ملفه الطبي</Note>
      ) : error && !record ? (
        <LoadError message="تعذّر تحميل الملف الطبي — لا يعني ذلك أنه فارغ" onRetry={() => void refetch()} />
      ) : isLoading || !record ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl bg-muted" />
          ))}
        </div>
      ) : (
        <>
          <div className="rounded-xl border border-border bg-card p-4">
            <p className="font-medium text-foreground">{record.patient.name ?? "بلا اسم"}</p>
            <PhoneLink phone={record.patient.phone} />
            {record.updatedAt ? (
              <p className="mt-1 text-xs text-muted-foreground">آخر تحديث للملف: {formatDate(record.updatedAt)}</p>
            ) : null}
          </div>
          {record.hasRecord ? <FileCards record={record} /> : <Note>لا يوجد ملف طبي مسجّل لهذا المريض بعد</Note>}
        </>
      )}
    </div>
  );
}

const Note = ({ children }: { children: React.ReactNode }) => (
  <p className="rounded-xl border border-border bg-card py-16 text-center text-sm text-muted-foreground">{children}</p>
);

function Card({ label, Icon, children }: { label: string; Icon: LucideIcon; children: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border border-border bg-card p-4">
      <h2 className="mb-2 flex items-center gap-2 text-xs font-semibold text-muted-foreground">
        <Icon size={16} aria-hidden />
        {label}
      </h2>
      {children}
    </section>
  );
}

/** «لم يُسجَّل» rather than a dash: not written is not the same as none. */
function Lines({ items }: { items: string[] }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">لم يُسجَّل</p>;
  return (
    <ul className="space-y-1 text-sm text-foreground">
      {items.map((t) => (
        <li key={t} className="whitespace-pre-line">{t}</li>
      ))}
    </ul>
  );
}

const Head = ({ title, status, date }: { title: string; status: string; date: string }) => (
  <p className="mb-1.5 flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
    {title}
    <Pill>{status}</Pill>
    <span className="text-xs font-normal text-muted-foreground">{formatDate(date)}</span>
  </p>
);

function FileCards({ record }: { record: MedicalRecord }) {
  const written = useMemo(
    () =>
      [
        { label: "الحساسية", items: linesOf(record.allergies), Icon: AlertTriangle },
        { label: "الأمراض المزمنة", items: linesOf(record.chronicDiseases), Icon: Heart },
        { label: "الأدوية الحالية", items: linesOf(record.currentMedications), Icon: PillIcon },
        { label: "التاريخ المرضي", items: linesOf(record.medicalHistory), Icon: History },
      ] as const,
    [record]
  );
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {written.map((f) => (
        <Card key={f.label} label={f.label} Icon={f.Icon}>
          <Lines items={f.items} />
        </Card>
      ))}
      <Card label="الطبيب المعالج" Icon={Stethoscope}>
        <Lines items={record.treatingDoctorName ? [record.treatingDoctorName] : []} />
      </Card>
      <Card label="آخر التحاليل" Icon={FlaskConical}>
        {record.latestLabResults.length === 0 ? (
          <Lines items={[]} />
        ) : (
          <ul className="space-y-4">
            {record.latestLabResults.map((l) => (
              <li key={l.id}>
                <Head title={l.sampleType} status={labelOf(LAB_SAMPLE_STATUS_LABELS, l.status)} date={l.createdAt} />
                <ResultList value={readResults(l.results)} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card label="آخر الأشعة" Icon={ScanLine}>
        {record.latestRadiology.length === 0 ? (
          <Lines items={[]} />
        ) : (
          <ul className="space-y-4">
            {record.latestRadiology.map((r) => (
              <li key={r.id} className="space-y-1.5">
                <Head title={r.requestType} status={labelOf(RADIOLOGY_STATUS_LABELS, r.status)} date={r.createdAt} />
                {r.report?.trim() ? <p className="whitespace-pre-line text-sm text-foreground">{r.report}</p> : null}
                <ImageLinks images={r.images} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card label="الوصفات السابقة" Icon={PillIcon}>
        {record.previousPrescriptions.length === 0 ? (
          <Lines items={[]} />
        ) : (
          <ul className="space-y-4">
            {record.previousPrescriptions.map((p) => (
              <li key={p.id}>
                <Head title={p.doctorName ?? "طبيب غير متاح"} status={labelOf(PRESCRIPTION_STATUS_LABELS, p.status)} date={p.createdAt} />
                <MedicationList value={readMedications(p.medications)} />
                {p.notes ? <p className="mt-1.5 whitespace-pre-line text-xs text-muted-foreground">{p.notes}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
