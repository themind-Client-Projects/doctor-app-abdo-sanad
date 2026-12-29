import {
  MEDICATION_FORM_LABELS,
  RADIOLOGY_EXAM_LABELS,
  type ReferralKind,
} from "@/server/services/referral-forms";

/**
 * What a referral asks for — the tests, the medicines, the safety answers. On
 * the printed sheet and in the dialogs, so a section reads the request where it
 * works on it: the dialogs showed only the title, and a pharmacy had to print a
 * page to learn which medicine it was for.
 */

/**
 * `clinical` is already parsed and narrowed by `decorateReferral`, so each
 * branch reads the fields its own schema guarantees.
 */
export function ClinicalSection({ kind, clinical }: { kind: ReferralKind; clinical: unknown }) {
  if (!clinical || typeof clinical !== "object") return null;
  const c = clinical as Record<string, unknown>;

  if (kind === "RADIOLOGY") {
    const exams = Array.isArray(c.examTypes) ? (c.examTypes as string[]) : [];
    return (
      <>
        <Section title="الفحص المطلوب">
          <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 print:grid-cols-2">
            {exams.map((code) => (
              <li key={code}>• {RADIOLOGY_EXAM_LABELS[code] ?? code}</li>
            ))}
            {typeof c.examOther === "string" && c.examOther ? <li>• {c.examOther}</li> : null}
          </ul>
        </Section>

        {/* Boxed, because a technician scans for these before positioning the
            patient — burying them in prose is how they get missed. */}
        <Section title="أسئلة السلامة">
          <div className="rounded-lg border border-foreground/30 p-3">
            <Grid>
              <Cell label="حساسية من الصبغة">{yesNo(c.contrastAllergy)}</Cell>
              <Cell label="احتمال حمل">{yesNo(c.possiblePregnancy)}</Cell>
              <Cell label="جهاز معدني مزروع">{yesNo(c.metalImplant)}</Cell>
            </Grid>
            {typeof c.otherSafetyNotes === "string" && c.otherSafetyNotes ? (
              <p className="mt-2 text-sm text-muted-foreground">{c.otherSafetyNotes}</p>
            ) : null}
          </div>
        </Section>

        <Notes label="ملاحظات لطبيب الأشعة" value={c.radiologistNotes} />
        <Notes label="تعليمات للمريض" value={c.patientInstructions} />
      </>
    );
  }

  if (kind === "PHARMACY") {
    const meds = Array.isArray(c.medications)
      ? (c.medications as Record<string, string>[])
      : [];
    return (
      <>
        <Section title="الأدوية">
          <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-foreground/40 text-start">
                {["الدواء", "الشكل", "الجرعة", "طريقة الاستعمال", "المدة"].map((h) => (
                  <th key={h} className="px-2 py-1.5 text-start text-xs font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {meds.map((m, i) => (
                // A drug's dose must never be orphaned onto the next page from
                // its name.
                <tr key={`${m.name}-${i}`} className="break-inside-avoid border-b border-border">
                  <td className="px-2 py-2 font-medium">
                    {m.name}
                    {m.notes ? (
                      <span className="block text-xs font-normal text-muted-foreground">
                        {m.notes}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-2 py-2">{MEDICATION_FORM_LABELS[m.form] ?? m.form}</td>
                  <td className="px-2 py-2">{m.dose}</td>
                  <td className="px-2 py-2">{m.route}</td>
                  <td className="px-2 py-2">{m.duration}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </Section>
        <Notes label="ملاحظات الطبيب" value={c.doctorNotes} />
      </>
    );
  }

  if (kind === "LAB") {
    const tests = Array.isArray(c.tests) ? (c.tests as string[]) : [];
    return (
      <>
        <Section title="الفحوصات المطلوبة">
          <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 print:grid-cols-2">
            {tests.map((t, i) => (
              <li key={`${t}-${i}`}>• {t}</li>
            ))}
          </ul>
          {c.fastingRequired === true ? (
            <p className="mt-3 inline-block rounded-md border border-foreground/30 px-2.5 py-1 text-sm font-medium">
              الصيام مطلوب
            </p>
          ) : null}
        </Section>
        <Notes label="ملاحظات سريرية" value={c.clinicalNotes} />
      </>
    );
  }

  // DOCTOR
  const vitals = (c.vitals ?? {}) as Record<string, unknown>;
  const summary = Array.isArray(c.summary) ? (c.summary as string[]) : [];
  const hasVitals =
    vitals.bloodPressure !== undefined ||
    vitals.pulse !== undefined ||
    vitals.temperature !== undefined;

  return (
    <>
      {c.referralType ? (
        <Section title="نوع الإحالة">
          <p className="text-sm">{String(c.referralType)}</p>
        </Section>
      ) : null}

      {hasVitals ? (
        <Section title="العلامات الحيوية">
          <Grid>
            <Cell label="ضغط الدم">
              <span dir="ltr">{(vitals.bloodPressure as string) ?? "—"}</span>
            </Cell>
            <Cell label="النبض">
              {vitals.pulse === undefined ? "—" : `${vitals.pulse} / دقيقة`}
            </Cell>
            <Cell label="الحرارة">
              {vitals.temperature === undefined ? "—" : `${vitals.temperature}°`}
            </Cell>
          </Grid>
        </Section>
      ) : null}

      {summary.length > 0 ? (
        <Section title="الملخص السريري">
          <ul className="space-y-1 text-sm">
            {summary.map((line, i) => (
              <li key={`${line}-${i}`}>• {line}</li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Notes label="الحساسية" value={c.allergies} />
    </>
  );
}

/** A stated NO is a clinical answer; a blank is not. Never render one as the other. */
function yesNo(value: unknown): string {
  if (value === true) return "نعم";
  if (value === false) return "لا";
  return "—";
}

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-5 break-inside-avoid">
      <h2 className="mb-2 border-b border-border pb-1 text-sm font-bold">{title}</h2>
      {children}
    </section>
  );
}

export function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-3 print:grid-cols-3">{children}</div>;
}

export function Cell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      {/* Wraps rather than truncates. On a screen an ellipsis invites a hover;
          on paper it deletes the end of a patient's name with no way to recover
          it. */}
      <p className="break-words text-sm font-medium">{children}</p>
    </div>
  );
}

function Notes({ label, value }: { label: string; value: unknown }) {
  if (typeof value !== "string" || value.trim() === "") return null;
  return (
    <Section title={label}>
      <p className="whitespace-pre-wrap text-sm leading-relaxed">{value}</p>
    </Section>
  );
}
