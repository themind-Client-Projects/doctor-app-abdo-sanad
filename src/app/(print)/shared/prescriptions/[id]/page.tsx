import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { PrintButton } from "@/components/features/referrals/print-button";
import { PdfButton } from "@/components/features/prescriptions/share-buttons";
import { PrescriptionSheet, loadPrescriptionSheet } from "@/components/features/prescriptions/prescription-sheet";
import { sharedPrescriptionId } from "@/server/services/prescription-share";
import { PRESCRIPTION_KIND_TITLES } from "@/server/services/prescription-docs";

/**
 * A document shared to the patient's WhatsApp (#29) — the same sheet the
 * doctor printed, opened without signing in.
 *
 * Only with a valid signature for THIS document, before the link's expiry, and
 * while the document is live: a wrong, altered or expired link, or a document
 * cancelled since, reads exactly like an id that does not exist. Never indexed.
 */

export const metadata: Metadata = {
  title: "وثيقة طبية — وريد",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ e?: string; c?: string }>;
};

export default async function SharedPrescriptionPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { e, c } = await searchParams;
  const allowed = await sharedPrescriptionId(id, e, c);
  if (!allowed) notFound();

  const data = await loadPrescriptionSheet(allowed);
  if (!data) notFound();

  return (
    <div className="mx-auto max-w-[820px] px-4 py-6 print:px-0 print:py-0">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-lg font-bold text-foreground">{PRESCRIPTION_KIND_TITLES[data.kind]}</h1>
          <p className="text-sm text-muted-foreground">أرسلها طبيبك عبر وريد — يمكنك حفظها أو طباعتها</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PdfButton fileName={`${PRESCRIPTION_KIND_TITLES[data.kind]}-${data.row.id.slice(-8).toUpperCase()}`} />
          <PrintButton />
        </div>
      </div>
      <PrescriptionSheet data={data} />
    </div>
  );
}
