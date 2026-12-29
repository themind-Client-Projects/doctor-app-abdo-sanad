import { notFound } from "next/navigation";
import type { Metadata } from "next";
import type { UserRole } from "@prisma/client";
import { renderSVG } from "uqr";
import { ROLES, pageIdentity } from "@/lib/api-auth";
import { prisma } from "@/lib/prisma";
import { formatDate, formatDateTime } from "@/lib/format";
import { PARTNER_TYPE_LABELS, REFERRAL_PRIORITY_LABELS } from "@/lib/labels";
import { Cell, ClinicalSection, Grid, Section } from "@/components/features/referrals/clinical-section";
import { PageActions } from "@/components/features/referrals/page-actions";
import { PrintButton } from "@/components/features/referrals/print-button";
import { publicPhone } from "@/lib/phone";
import {
  REFERRAL_EVENT_LABELS,
  REFERRAL_INCLUDE,
  REFERRAL_KIND_LABELS,
  REFERRAL_VALIDITY_DAYS,
  type ReferralEventStatus,
  ageFrom,
  decorateReferral,
  patientNumber,
  referralScopeFor,
  complexContextFor,
  type ReferralKind,
} from "@/server/services/referral";

/**
 * The printed referral — the paper the client's four mockups describe.
 *
 * The send dialog has promised "تُرسل إلكترونياً ويمكن طباعتها" since the
 * feature shipped, with nothing behind it. This is that document, and it is
 * where the verification QR finally has somewhere to be: a code nobody can
 * scan verifies nothing.
 *
 * Server-rendered end to end. The QR is an SVG built on the server, so no QR
 * library reaches the browser bundle and the sheet prints identically whether
 * or not JavaScript ran.
 *
 * AUTHORISATION IS THIS PAGE'S OWN JOB. It sits outside the `/dashboard` tree,
 * which is what keeps the sidebar off the paper, and therefore outside
 * `src/proxy.ts`'s matcher. That matcher was never the boundary anyway — its
 * own comment says so — so the check here is the same `referralScopeFor` every
 * API read uses: sender, recipient, or platform role. Nobody else.
 */

export const metadata: Metadata = {
  title: "وثيقة إحالة",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export default async function PrintReferralPage({ params }: Props) {
  const { id } = await params;

  const identity = await pageIdentity();
  if (!identity) notFound();

  // The ROLES.STAFF half, which `referralScopeFor` does not make. Partner scope
  // and role are independent dimensions here, and the API this page mirrors
  // checks both — `withAuth({ roles: ROLES.STAFF })` on every referral read.
  // Defence in depth: `complexContextFor` now also refuses a PATIENT.
  if (!(ROLES.STAFF as readonly UserRole[]).includes(identity.role)) notFound();

  const ctx = await complexContextFor(identity);

  // Not `findUnique` then check: scoping in the query means a caller who is not
  // a party gets the same "no such document" as a wrong id, with no timing or
  // error-shape difference to tell the two apart.
  const row = await prisma.complexReferral.findFirst({
    where: { AND: [{ id }, referralScopeFor(identity, ctx)] },
    include: REFERRAL_INCLUDE,
  });
  if (!row) notFound();

  const referral = decorateReferral(row, ctx?.partnerId ?? null);

  // The patient's own identifiers are not on the referral row — they are the
  // patient's, and printed forms carry them under المريض.
  const patient = await prisma.user.findUnique({
    where: { id: row.patientId },
    select: { patientSeq: true, dateOfBirth: true, gender: true },
  });

  const age = ageFrom(patient?.dateOfBirth);

  // `border: 1` keeps the quiet zone the spec requires — a QR printed flush to
  // its neighbour is one many scanners refuse to read.
  //
  // Null when the signing secret is unusable. The document still prints — the
  // clinical content is the point and a pharmacist needs it — but it prints
  // WITHOUT a QR rather than with one that verifies nothing.
  const qr = referral.verifyUrl
    ? renderSVG(referral.verifyUrl, { ecc: "M", border: 1, pixelSize: 4 })
    : null;

  const sender = row.fromPartner;
  const senderDoctor = sender.user?.doctorProfile;

  return (
    <div className="mx-auto max-w-[820px] px-4 py-6 print:px-0 print:py-0">
      <div className="mb-4 flex items-center justify-between print:hidden">
        <div>
          <h1 className="text-lg font-bold text-foreground">
            {REFERRAL_KIND_LABELS[referral.kind as ReferralKind]}
          </h1>
          <p className="text-sm text-muted-foreground">
            راجع الوثيقة قبل الطباعة — تُطبع بحجم A4
          </p>
        </div>
        <PageActions>
          <PrintButton />
        </PageActions>
      </div>

      <article className="rounded-2xl border border-border bg-card p-8 text-foreground shadow-sm print:rounded-none print:border-0 print:p-0 print:shadow-none">
        {/* ── الترويسة ─────────────────────────────────────────── */}
        <header className="flex items-start justify-between gap-6 border-b-2 border-foreground/80 pb-4">
          <div className="min-w-0">
            <p className="text-2xl font-bold leading-tight">{sender.name}</p>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {PARTNER_TYPE_LABELS[sender.type as keyof typeof PARTNER_TYPE_LABELS] ?? sender.type}
              {senderDoctor?.specialty ? ` — ${senderDoctor.specialty.name}` : ""}
            </p>
            {sender.address ? (
              <p className="mt-0.5 text-xs text-muted-foreground">{sender.address}</p>
            ) : null}
            <p className="mt-0.5 text-xs text-muted-foreground" dir="ltr">
              {sender.phone ?? ""}
            </p>
            {senderDoctor?.licenseNumber ? (
              <p className="mt-1 text-xs text-muted-foreground">
                رقم الترخيص: <span dir="ltr">{senderDoctor.licenseNumber}</span>
              </p>
            ) : null}
          </div>

          <div className="shrink-0 text-end">
            <p className="text-lg font-bold">{REFERRAL_KIND_LABELS[referral.kind as ReferralKind]}</p>
            <p className="mt-1 font-mono text-sm" dir="ltr">
              {referral.referenceNumber}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              التاريخ: {formatDate(referral.createdAt)}
            </p>
            <PriorityMark priority={row.priority} />
          </div>
        </header>

        {/* ── المريض ───────────────────────────────────────────── */}
        <Section title="بيانات المريض">
          <Grid>
            <Cell label="الاسم">{row.patientName}</Cell>
            <Cell label="رقم المريض">
              <span className="font-mono" dir="ltr">
                {patient ? patientNumber(patient.patientSeq, referral.createdAt) : "—"}
              </span>
            </Cell>
            <Cell label="الهاتف">
              <span dir="ltr">{publicPhone(row.patientPhone)}</span>
            </Cell>
            <Cell label="العمر">{age === null ? "—" : `${age} سنة`}</Cell>
            <Cell label="الجنس">{patient?.gender ?? "—"}</Cell>
            <Cell label="المجمّع">{row.complex.name}</Cell>
          </Grid>
        </Section>

        {/* ── الجهة المستلمة ───────────────────────────────────── */}
        <Section title="الجهة المستلمة">
          <Grid>
            <Cell label="الاسم">{row.toPartner.name}</Cell>
            <Cell label="النوع">
              {PARTNER_TYPE_LABELS[row.toPartner.type as keyof typeof PARTNER_TYPE_LABELS] ??
                row.toPartner.type}
            </Cell>
          </Grid>
        </Section>

        {/* ── الطلب ────────────────────────────────────────────── */}
        <Section title="الطلب">
          <p className="font-medium">{row.title}</p>
          {row.description ? (
            <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">
              {row.description}
            </p>
          ) : null}
        </Section>

        <ClinicalSection kind={referral.kind as ReferralKind} clinical={referral.clinical} />

        {/* ── مسار الوثيقة ─────────────────────────────────────── */}
        {/* The track the client's form draws — أُرسل ← استُلم ← رُوجع ← أُعيدت ←
            عُولجت — with a real timestamp under each step. Read from the event
            log rather than inferred from the current status, which cannot say
            WHEN anything happened, nor that a re-referral happened at all. */}
        <Section title="مسار الوثيقة">
          <ol className="flex flex-wrap gap-x-6 gap-y-2">
            {row.events.map((event) => (
              <li key={event.id} className="min-w-0">
                <p className="text-sm font-medium">
                  {REFERRAL_EVENT_LABELS[event.status as ReferralEventStatus] ?? event.status}
                </p>
                {/* Time, not just the date: several stages routinely happen on
                    the same day, and a track that cannot order them is not a
                    track. */}
                <p className="text-[11px] text-muted-foreground">{formatDateTime(event.at)}</p>
                {event.note ? (
                  <p className="text-[11px] text-muted-foreground">{event.note}</p>
                ) : null}
              </li>
            ))}
          </ol>
        </Section>

        {/* ── النتيجة ──────────────────────────────────────────── */}
        {row.resultSummary ? (
          <Section title="النتيجة">
            <p className="whitespace-pre-wrap text-sm leading-relaxed">{row.resultSummary}</p>
          </Section>
        ) : null}

        {/* ── التذييل: التوقيع والتحقق ─────────────────────────── */}
        {/* `break-inside-avoid`: the signature line and the verification QR are
            one unit. Split across a page break, a second sheet arrives carrying
            a QR and no document, which is exactly the thing a verifier must not
            be handed. */}
        <footer className="mt-8 flex break-inside-avoid items-end justify-between gap-8 border-t border-border pt-5">
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted-foreground">
              صالحة لمدة {REFERRAL_VALIDITY_DAYS} يوماً من تاريخ الإصدار
              {referral.expiresAt ? ` — حتى ${formatDate(referral.expiresAt)}` : ""}
            </p>
            <div className="mt-8 w-56 border-t border-foreground/60 pt-1.5 text-xs text-muted-foreground">
              توقيع وختم الجهة المُصدِرة
            </div>
          </div>

          <div className="shrink-0 text-center">
            {qr ? (
              <>
                {/* White plate under the QR: the modules must stay black-on-white
                    to scan, so it cannot inherit a dark surface. */}
                <div
                  className="mx-auto h-[104px] w-[104px] overflow-hidden rounded-md bg-white p-1 ring-1 ring-border [&>svg]:h-full [&>svg]:w-full"
                  // Built here from our own URL — no user input reaches it.
                  dangerouslySetInnerHTML={{ __html: qr }}
                />
                <p className="mt-1.5 max-w-[132px] text-[10px] leading-tight text-muted-foreground">
                  امسح للتحقق من صحة الوثيقة
                </p>
              </>
            ) : (
              <p className="max-w-[132px] text-[10px] leading-tight text-muted-foreground">
                تعذّر توليد رمز التحقق — راجع إعدادات الخادم
              </p>
            )}
          </div>
        </footer>
      </article>
    </div>
  );
}

/* --------------------------------- pieces --------------------------------- */

/**
 * مستوى الأولوية, printed only when it is not the default.
 *
 * Stamping "عادي" on every sheet trains the reader to skip the line, which is
 * exactly the line that must catch the eye on the one form in fifty that says
 * عاجل.
 */
function PriorityMark({ priority }: { priority: keyof typeof REFERRAL_PRIORITY_LABELS }) {
  if (priority === "NORMAL") return null;
  return (
    <p
      className={`mt-1.5 inline-block rounded border px-2 py-0.5 text-xs font-bold ${
        priority === "CRITICAL"
          ? "border-destructive text-destructive"
          : "border-foreground/50 text-foreground"
      }`}
    >
      {REFERRAL_PRIORITY_LABELS[priority]}
    </p>
  );
}
