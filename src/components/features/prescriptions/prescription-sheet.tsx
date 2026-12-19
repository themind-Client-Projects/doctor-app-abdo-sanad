import { prisma } from "@/lib/prisma";
import { letterheadFor } from "@/server/services/stored-files";
import { formatDate, formatDateTime } from "@/lib/format";
import {
  MEDICATION_FORM_LABELS,
  PRESCRIPTION_VALIDITY_DAYS,
  RADIOLOGY_EXAM_LABELS,
  ageFrom,
} from "@/server/services/referral-forms";
import {
  PRESCRIPTION_KIND_TITLES,
  ROUTE_LABELS,
  readBody,
  type PrescriptionKind,
  type PrescriptionRoute,
} from "@/server/services/prescription-docs";

/**
 * One prescription sheet — the doctor's letterhead, the patient, the document,
 * the footer. Rendered by the signed-in print page and by the shared link
 * (#29), so the paper a patient opens from WhatsApp is the paper the doctor
 * printed. Server-only: it reads the database.
 */

export async function loadPrescriptionSheet(id: string) {
  const row = await prisma.prescription.findFirst({
    where: { id, deletedAt: null },
    include: {
      doctor: {
        select: {
          licenseNumber: true,
          specialty: { select: { name: true } },
          user: {
            select: {
              name: true,
              phone: true,
              partner: {
                select: { id: true, name: true, address: true, phone: true, complex: { select: { id: true, name: true } } },
              },
            },
          },
        },
      },
    },
  });
  if (!row) return null;
  const patient = await prisma.user.findUnique({
    where: { id: row.patientId },
    select: { name: true, phone: true, dateOfBirth: true },
  });
  const holder = row.pharmacyId ?? row.recipientId;
  const recipient = holder
    ? await prisma.partner.findUnique({ where: { id: holder }, select: { name: true } })
    : null;

  const kind = (row.kind in PRESCRIPTION_KIND_TITLES ? row.kind : "PHARMACY") as PrescriptionKind;
  const body = readBody(kind, row.medications, row.details);
  const age = ageFrom(patient?.dateOfBirth);
  const doctor = row.doctor;
  const practice = doctor.user.partner;
  const issued = row.sentAt ?? row.createdAt;

  // #19/#29 — the letterhead operations or the admin uploaded: the doctor's
  // own, else their complex's. Without one, the text letterhead below stands.
  const letterhead = await letterheadFor(practice?.id, practice?.complex?.id);
  return { row, patient, recipient, kind, body, age, doctor, practice, issued, letterhead, sent: row.status !== "draft" };
}

export type PrescriptionSheetData = NonNullable<Awaited<ReturnType<typeof loadPrescriptionSheet>>>;

export function PrescriptionSheet({ data }: { data: PrescriptionSheetData }) {
  const { row, patient, recipient, kind, body, age, doctor, practice, issued, letterhead, sent } = data;
  return (
      <article className="rounded-2xl border border-border bg-card p-8 text-foreground shadow-sm print:rounded-none print:border-0 print:p-0 print:shadow-none">
      {/* ── الترويسة ─────────────────────────────────────────── */}
      {letterhead ? (
        // eslint-disable-next-line @next/next/no-img-element -- served by our own file route, printed as is
        <img src={letterhead} alt="الترويسة" className="mb-3 max-h-40 w-full object-contain" />
      ) : null}
      <header className="flex items-start justify-between gap-6 border-b-2 border-foreground/80 pb-4">
        <div className="min-w-0">
          {practice?.complex?.name ? (
            <p className="text-sm font-semibold text-muted-foreground">{practice.complex.name}</p>
          ) : null}
          <p className="text-2xl font-bold leading-tight">{doctor.user.name ?? practice?.name ?? "—"}</p>
          {doctor.specialty?.name ? (
            <p className="mt-0.5 text-sm text-muted-foreground">{doctor.specialty.name}</p>
          ) : null}
          {practice?.address ? <p className="mt-0.5 text-xs text-muted-foreground">{practice.address}</p> : null}
          <p className="mt-0.5 text-xs text-muted-foreground" dir="ltr">
            {practice?.phone ?? doctor.user.phone ?? ""}
          </p>
          {doctor.licenseNumber ? (
            <p className="mt-1 text-xs text-muted-foreground">رقم الإجازة: {doctor.licenseNumber}</p>
          ) : null}
        </div>
        <div className="shrink-0 text-left">
          <p className="text-lg font-bold">{PRESCRIPTION_KIND_TITLES[kind]}</p>
          <p className="font-mono text-xs text-muted-foreground" dir="ltr">
            #{row.id.slice(-8).toUpperCase()}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{formatDateTime(issued)}</p>
          {!sent ? <p className="mt-1 text-xs font-bold text-amber-600">مسودة</p> : null}
          {row.status === "cancelled" ? <p className="mt-1 text-xs font-bold text-destructive">ملغاة</p> : null}
        </div>
      </header>

      {/* ── المريض ───────────────────────────────────────────── */}
      <section className="mt-4 grid grid-cols-3 gap-3 rounded-xl border border-border p-3 text-sm">
        <div>
          <p className="text-xs text-muted-foreground">المريض</p>
          <p className="font-semibold">{patient?.name ?? "—"}</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">العمر</p>
          <p className="font-semibold">{age === null ? "—" : `${age} سنة`}</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">الهاتف</p>
          <p className="font-semibold" dir="ltr">
            {patient?.phone ?? "—"}
          </p>
        </div>
      </section>

      {/* ── المحتوى ──────────────────────────────────────────── */}
      <section className="mt-5">
        {body.kind === "PHARMACY" ? (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-foreground/40 text-right text-xs text-muted-foreground">
                <th className="py-1.5 font-semibold">#</th>
                <th className="py-1.5 font-semibold">الدواء</th>
                <th className="py-1.5 font-semibold">الشكل</th>
                <th className="py-1.5 font-semibold">الجرعة</th>
                <th className="py-1.5 font-semibold">طريقة الإعطاء</th>
                <th className="py-1.5 font-semibold">المدة</th>
              </tr>
            </thead>
            <tbody>
              {body.medications.map((m, i) => (
                <tr key={i} className="border-b border-border">
                  <td className="py-2">{i + 1}</td>
                  <td className="py-2 font-semibold">{m.name}</td>
                  <td className="py-2">{m.form ? (MEDICATION_FORM_LABELS[m.form] ?? m.form) : "—"}</td>
                  <td className="py-2">{m.dose || "—"}</td>
                  <td className="py-2">{m.route || "—"}</td>
                  <td className="py-2">{m.duration || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}

        {body.kind === "LAB" ? (
          <>
            <p className="mb-2 text-sm font-semibold">التحاليل المطلوبة</p>
            <ol className="list-decimal space-y-1 pr-5 text-sm">
              {body.details.tests.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ol>
            <Notes label="ملاحظات سريرية" text={body.details.clinicalNotes} />
          </>
        ) : null}

        {body.kind === "RADIOLOGY" ? (
          <>
            <p className="mb-2 text-sm font-semibold">الفحوصات المطلوبة</p>
            <ol className="list-decimal space-y-1 pr-5 text-sm">
              {body.details.exams.map((e, i) => (
                <li key={i}>
                  {RADIOLOGY_EXAM_LABELS[e.exam] ?? e.exam}
                  {e.region ? ` — ${e.region}` : ""}
                </li>
              ))}
            </ol>
            <Notes label="ملاحظات سريرية" text={body.details.clinicalNotes} />
          </>
        ) : null}

        {body.kind === "DOCTOR" ? (
          <dl className="space-y-2 text-sm">
            <Line label="الاختصاص المطلوب" text={body.details.specialty} />
            <Line label="الطبيب / المركز" text={body.details.targetName} />
            <Notes label="سبب الإحالة والملخص الطبي" text={body.details.reason} />
          </dl>
        ) : null}

        {body.kind === "OTHER" ? (
          <dl className="space-y-2 text-sm">
            <Line label="الطلب" text={body.details.title} />
            <Notes label="التوجيه أو الإجراء المطلوب" text={body.details.instructions} />
          </dl>
        ) : null}

        <Notes label="ملاحظات الطبيب" text={row.notes} />
      </section>

      {/* ── التذييل ──────────────────────────────────────────── */}
      <footer className="mt-8 flex items-end justify-between gap-6 border-t border-border pt-4 text-xs text-muted-foreground">
        <div className="space-y-1">
          <p>
            الجهة: {recipient?.name ?? (row.routeVia ? ROUTE_LABELS[row.routeVia as PrescriptionRoute] : "—")}
          </p>
          {row.expiresAt ? (
            <p>
              صالحة لمدة {PRESCRIPTION_VALIDITY_DAYS} يوماً — حتى {formatDate(row.expiresAt)}
            </p>
          ) : null}
          {row.dispensedAt ? (
            <p>
              صُرفت في {formatDateTime(row.dispensedAt)}
              {row.pharmacistName ? ` — ${row.pharmacistName}` : ""}
            </p>
          ) : null}
        </div>
        <div className="text-center">
          <div className="mb-1 h-10 w-44 border-b border-foreground/60" />
          <p>توقيع الطبيب وختمه</p>
        </div>
      </footer>
    </article>
  );
}

function Line({ label, text }: { label: string; text?: string | null }) {
  if (!text) return null;
  return (
    <div className="flex gap-2">
      <dt className="shrink-0 text-muted-foreground">{label}:</dt>
      <dd className="font-semibold">{text}</dd>
    </div>
  );
}

function Notes({ label, text }: { label: string; text?: string | null }) {
  if (!text) return null;
  return (
    <div className="mt-3">
      <p className="mb-1 text-xs font-semibold text-muted-foreground">{label}</p>
      <p className="whitespace-pre-line rounded-lg border border-border p-2.5 text-sm">{text}</p>
    </div>
  );
}
