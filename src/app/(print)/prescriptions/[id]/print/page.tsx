import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { auth } from "@/lib/auth";
import { isPlatformRole } from "@/lib/roles";
import { PrintButton } from "@/components/features/referrals/print-button";
import { PdfButton, ShareWhatsAppButton } from "@/components/features/prescriptions/share-buttons";
import { PrescriptionSheet, loadPrescriptionSheet } from "@/components/features/prescriptions/prescription-sheet";
import { PRESCRIPTION_KIND_TITLES } from "@/server/services/prescription-docs";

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

  const data = await loadPrescriptionSheet(id);
  if (!data) notFound();
  const { row, sent, kind } = data;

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

  // #29 — the four ways the owner listed: sent in the system (done on send),
  // printed, saved as PDF, and shared to WhatsApp. Sharing is for a sent,
  // live document, by the doctor who wrote it or the platform.
  const mayShare =
    sent &&
    row.status !== "cancelled" &&
    (isPlatformRole(user.role) || (user.role === "DOCTOR" && user.doctorProfileId === row.doctorId));

  return (
    <div className="mx-auto max-w-[820px] px-4 py-6 print:px-0 print:py-0">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-lg font-bold text-foreground">{PRESCRIPTION_KIND_TITLES[kind]}</h1>
          <p className="text-sm text-muted-foreground">
            {sent ? "راجع الوثيقة قبل الطباعة — تُطبع بحجم A4" : "مسودة — لم تُرسل بعد"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {mayShare ? <ShareWhatsAppButton prescriptionId={row.id} /> : null}
          <PdfButton fileName={`${PRESCRIPTION_KIND_TITLES[kind]}-${row.id.slice(-8).toUpperCase()}`} />
          <PrintButton />
        </div>
      </div>

      <PrescriptionSheet data={data} />
    </div>
  );
}
