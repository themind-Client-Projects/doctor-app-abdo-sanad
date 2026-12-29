"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { HeartPulse, Stethoscope } from "lucide-react";
import { useAllRows } from "@/hooks/use-all-rows";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { FormDialog, Field, fieldClass } from "@/components/data/form-dialog";
import { LineListField } from "@/components/data/line-list-field";
import { SearchableSelect, type SelectOption } from "@/components/data/searchable-select";
import { LoadError } from "@/components/shared/load-error";
import { invalidate } from "@/lib/request-cache";
import { formatDate } from "@/lib/format";
import { changedFields, draftOf, rebaseDraft, type RecordDraft } from "./record-draft";

// ─────────────────────────────────────────────────────────────
// الملف الطبي المختصر — the writer the file never had.
//
// `PUT /api/medical-records/[patientId]` has always existed, complete and
// carefully guarded: SUPER_ADMIN, DOCTOR and NURSE only, each checked for a
// real care relationship with this patient, upserting so the first save
// creates the file. Nothing called it. No screen, no service, no seed — so the
// GET 404'd for every patient and the operations screen sat on its empty state
// forever, with all eight fields of the requirement unreachable.
//
// The clinical cost is specific: allergies ARE captured today, but only inside
// a referral form, and never copied anywhere a later reader would look. A
// nurse pulling a patient up before a home blood draw had no allergy
// information and no way for anyone to enter it.
//
// Only the four AUTHORED fields are edited here. آخر التحاليل، آخر الأشعة and
// الوصفات السابقة are derived by the endpoint from the lab, radiology and
// prescription records that already exist — "latest" has to mean the actual
// latest, and a typed copy is stale the moment the next result lands.
// ─────────────────────────────────────────────────────────────

export type MedicalRecord = {
  medicalHistory: string | null;
  chronicDiseases: unknown;
  allergies: unknown;
  currentMedications: unknown;
  treatingDoctorId: string | null;
  treatingDoctorName: string | null;
  previousPrescriptions: { id: string; createdAt: string }[];
  latestLabResults: { id: string; createdAt: string }[];
  latestRadiology: { id: string; createdAt: string }[];
  updatedAt: string | null;
};

export function MedicalRecordDrawer({
  patientId,
  patientName,
  onClose,
}: {
  patientId: string | null;
  patientName: string;
  onClose: () => void;
}) {
  const open = patientId !== null;

  // A patient with no file yet comes back empty, not as an error. So an error
  // is a failure, and the form stays shut on it: opened blank over a file that
  // did not load, «حفظ» would have erased the patient's allergies.
  const { data, error, refetch } = useDashboardData<MedicalRecord>({
    url: patientId ? `/api/medical-records/${patientId}` : "",
    enabled: open,
  });

  const { data: doctors, error: doctorsError } = useAllRows<{ id: string; name: string }>({
    url: "/api/public/doctors",
    enabled: open,
  });
  // The directory lists only doctors on sale now: one the file already names,
  // suspended since, read as «اختر الطبيب» as if none were set.
  const doctorOptions = useMemo<SelectOption[]>(() => {
    const list = (doctors ?? []).map((d) => ({ value: d.id, label: d.name }));
    const current = data?.treatingDoctorId;
    return current && !list.some((d) => d.value === current)
      ? [{ value: current, label: data?.treatingDoctorName ?? "الطبيب الحالي" }, ...list]
      : list;
  }, [doctors, data?.treatingDoctorId, data?.treatingDoctorName]);

  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [draft, setDraft] = useState<RecordDraft | null>(null);
  /** The file as the draft was started from, and when it was last saved then. */
  const [base, setBase] = useState<{ fields: RecordDraft; updatedAt: string | null } | null>(null);
  const edit = (change: Partial<RecordDraft>) => setDraft((d) => (d ? { ...d, ...change } : d));
  /** Somebody saved the file while this form was open: their copy, then ours on it. */
  const [clash, setClash] = useState<"stale" | "loading" | "merged" | null>(null);

  // The form is filled from an answer asked for NOW. Filled from the copy kept
  // in memory, it held the file as it was before the last save, and saving again
  // erased what had just been added — a penicillin allergy, for one.
  const [freshFor, setFreshFor] = useState<string | null>(null);
  useEffect(() => {
    if (open && patientId) void refetch().then(() => setFreshFor(patientId));
  }, [open, patientId, refetch]);

  // Closing forgets the draft, so reopening always re-seeds from the row —
  // the same guard the referral dialogs carry.
  if (!open && (loadedFor !== null || freshFor !== null)) {
    setLoadedFor(null);
    setFreshFor(null);
    setClash(null);
  }

  if (open && patientId && loadedFor !== patientId && freshFor === patientId && data && !error) {
    const fields = draftOf(data);
    setLoadedFor(patientId);
    setDraft(fields);
    setBase({ fields, updatedAt: data.updatedAt });
  }

  // The newer copy has arrived: what was typed is put back on it.
  if (clash === "loading" && draft && base && data && data.updatedAt !== base.updatedAt) {
    const fields = draftOf(data);
    setDraft(rebaseDraft(draft, base.fields, fields));
    setBase({ fields, updatedAt: data.updatedAt });
    setClash("merged");
  }

  const changes = draft && base ? changedFields(draft, base.fields) : {};

  const { mutate: save, isPending } = useMutation(
    async (id: string) =>
      apiFetch(`/api/medical-records/${id}`, {
        method: "PUT",
        body: JSON.stringify({ ...changes, expectedUpdatedAt: base?.updatedAt ?? null }),
      }),
    {
      successMessage: "تم حفظ الملف الطبي",
      onSuccess: () => {
        if (patientId) invalidate(`/api/medical-records/${patientId}`);
        onClose();
      },
      onError: (e) => {
        if (e.status === 409) setClash("stale");
      },
    }
  );

  const submit = useCallback(() => {
    if (patientId && loadedFor === patientId) void save(patientId);
  }, [patientId, loadedFor, save]);

  const derivedCount =
    (data?.previousPrescriptions?.length ?? 0) +
    (data?.latestLabResults?.length ?? 0) +
    (data?.latestRadiology?.length ?? 0);

  if (open && (loadedFor !== patientId || !draft)) {
    return (
      <FormDialog open readOnly title="الملف الطبي المختصر" description={patientName} onClose={onClose} onSubmit={onClose}>
        {error ? (
          <LoadError message="تعذّر تحميل الملف — لا يُفتح للتعديل حتى يُحمَّل" onRetry={() => void refetch()} />
        ) : (
          <p className="text-sm text-muted-foreground">جاري تحميل الملف...</p>
        )}
      </FormDialog>
    );
  }

  return (
    <FormDialog
      open={open}
      title="الملف الطبي المختصر"
      description={patientName}
      onClose={onClose}
      onSubmit={submit}
      isPending={isPending}
      submitLabel="حفظ"
      submitDisabled={clash === "stale" || clash === "loading" || Object.keys(changes).length === 0}
    >
      {clash ? (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-sm text-foreground"
        >
          {clash === "merged" ? (
            <p>هذه أحدث نسخة من الملف، وعليها ما كتبته. راجعها ثم احفظ.</p>
          ) : (
            <>
              <p>عُدّل هذا الملف أثناء كتابتك، فلم يُحفظ. ما كتبته باقٍ هنا.</p>
              <button
                type="button"
                disabled={clash === "loading" && !error}
                onClick={() => {
                  setClash("loading");
                  void refetch();
                }}
                className="mt-1 min-h-11 font-bold text-primary hover:underline disabled:opacity-50 md:min-h-0"
              >
                {error ? "تعذّر التحميل — أعد المحاولة" : clash === "loading" ? "جاري التحميل..." : "تحميل أحدث نسخة"}
              </button>
            </>
          )}
        </div>
      ) : null}

      <Field label="التاريخ المرضي" htmlFor="mr-history" hint="اختياري">
        <textarea
          id="mr-history"
          className={`${fieldClass} h-24 py-2.5`}
          value={draft?.medicalHistory ?? ""}
          onChange={(e) => edit({ medicalHistory: e.target.value })}
          maxLength={2000}
        />
      </Field>

      {/* The lists keep their own text once shown, so a newer copy starts them again. */}
      <LineListField
        key={`chronic-${base?.updatedAt}`}
        id="mr-chronic"
        label="الأمراض المزمنة"
        hint="مرض في كل سطر"
        items={draft?.chronicDiseases ?? []}
        onChange={(chronicDiseases) => edit({ chronicDiseases })}
        rows="h-20"
      />

      <LineListField
        key={`allergies-${base?.updatedAt}`}
        id="mr-allergies"
        label="الحساسية"
        hint="حساسية في كل سطر — اكتب «لا توجد» إن لم تكن هناك"
        items={draft?.allergies ?? []}
        onChange={(allergies) => edit({ allergies })}
        rows="h-20"
      />

      <LineListField
        key={`medications-${base?.updatedAt}`}
        id="mr-medications"
        label="الأدوية الحالية"
        hint="دواء في كل سطر"
        items={draft?.currentMedications ?? []}
        onChange={(currentMedications) => edit({ currentMedications })}
        rows="h-20"
      />

      <Field label="الطبيب المعالج" htmlFor="mr-doctor" hint="اختياري">
        <SearchableSelect
          id="mr-doctor"
          value={draft?.treatingDoctorId ?? ""}
          onChange={(treatingDoctorId) => edit({ treatingDoctorId })}
          options={doctorOptions}
          placeholder="اختر الطبيب"
          emptyMessage={doctorsError ? "تعذّر تحميل قائمة الأطباء" : "لا أطباء"}
        />
      </Field>

      {/* Read-only, and said so: these come from the lab, radiology and
          prescription records themselves. */}
      <div className="rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
        <p className="mb-1 flex items-center gap-1.5 font-bold text-foreground">
          <HeartPulse className="h-3.5 w-3.5" aria-hidden />
          آخر التحاليل، آخر الأشعة والوصفات السابقة
        </p>
        {derivedCount > 0 ? (
          <p>
            {data?.latestLabResults?.length ?? 0} تحليل ·{" "}
            {data?.latestRadiology?.length ?? 0} أشعة ·{" "}
            {data?.previousPrescriptions?.length ?? 0} وصفة — تُقرأ من سجلات المريض
            نفسها ولا تُكتب هنا.
          </p>
        ) : (
          <p>لا توجد نتائج أو وصفات مسجّلة لهذا المريض بعد.</p>
        )}
        {data?.treatingDoctorName ? (
          <p className="mt-1 flex items-center gap-1.5">
            <Stethoscope className="h-3.5 w-3.5" aria-hidden />
            الطبيب المعالج الحالي: {data.treatingDoctorName}
          </p>
        ) : null}
        {data?.updatedAt ? (
          <p className="mt-1">آخر تحديث للملف: {formatDate(data.updatedAt)}</p>
        ) : null}
      </div>
    </FormDialog>
  );
}
