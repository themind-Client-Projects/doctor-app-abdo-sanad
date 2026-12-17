import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { auth } from "@/lib/auth";
import { isPlatformRole } from "@/lib/roles";
import { prisma } from "@/lib/prisma";
import { formatDate, formatDateTime } from "@/lib/format";
import { PrintButton } from "@/components/features/referrals/print-button";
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
 * The printed sheet for every kind the doctor's form writes — «عرض / طباعة»
 * on each row of the table (#17) and «طباعة الوصفة» in the form (#18).
 *
 * The letterhead is the doctor's complex, name and specialty, from the
 * records the platform already holds. #19/#29 ask for templates and
 * letterheads uploaded and managed by operations and the admin; that waits on
 * file storage and is built with #26–#31.
 *
 * AUTHORISATION IS THIS PAGE'S OWN JOB — it sits outside `/dashboard`, so
 * outside the proxy. The sheet opens for whoever the document concerns: the
 * doctor who wrote it, the section holding it, the patient it was written for
 * once it was sent, and the platform. Anyone else gets the same "no such
 * document" as a wrong id.
 */

export const metadata: Metadata = {
  title: "وصفة — وريد",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export default async function PrintPrescriptionPage({ params }: Props) {
  const { id } = await params;
  const session = await auth();
  const user = session?.user;
  if (!user?.id || !user.role) notFound();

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
              partner: { select: { name: true, address: true, phone: true, complex: { select: { name: true } } } },
            },
          },
        },
      },
    },
  });
  if (!row) notFound();

  const sent = row.status !== "draft";
  const allowed =
    isPlatformRole(user.role) ||
    (user.role === "DOCTOR" && user.doctorProfileId === row.doctorId) ||
    (sent && user.role === "PATIENT" && user.id === row.patientId) ||
    (sent && user.role === "PHARMACY" && Boolean(user.partnerId) && row.pharmacyId === user.partnerId) ||
    (sent &&
      (user.role === "LAB" || user.role === "RADIOLOGY") &&
      Boolean(user.partnerId) &&
      row.recipientId === user.partnerId);
  if (!allowed) notFound();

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

  return (
    <div className="mx-auto max-w-[820px] px-4 py-6 print:px-0 print:py-0">
      <div className="mb-4 flex items-center justify-between print:hidden">
        <div>
          <h1 className="text-lg font-bold text-foreground">{PRESCRIPTION_KIND_TITLES[kind]}</h1>
          <p className="text-sm text-muted-foreground">
            {sent ? "راجع الوثيقة قبل الطباعة — تُطبع بحجم A4" : "مسودة — لم تُرسل بعد"}
          </p>
        </div>
        <PrintButton />
      </div>

      <article className="rounded-2xl border border-border bg-card p-8 text-foreground shadow-sm print:rounded-none print:border-0 print:p-0 print:shadow-none">
        {/* ── الترويسة ─────────────────────────────────────────── */}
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
                    <td className="py-2">{m.dose}</td>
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
    </div>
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
