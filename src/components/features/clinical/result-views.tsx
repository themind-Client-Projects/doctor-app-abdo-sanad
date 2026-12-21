"use client";

import { ExternalLink } from "lucide-react";
import { FormDialog } from "@/components/data/form-dialog";
import { ResultList, readResults } from "@/components/features/clinical/result-rows";
import { imageLinks } from "@/lib/clinical-stages";

/** The study's images, each opened where the centre keeps it. */
export function ImageLinks({ images }: { images: unknown }) {
  // Old rows were written unchecked; only a web address becomes a link.
  const links = imageLinks(images).filter((u) => u.startsWith("/") || /^https?:\/\//i.test(u));
  if (links.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {links.map((url, i) => (
        <li key={url}>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-accent"
          >
            <ExternalLink size={12} aria-hidden /> صورة {i + 1}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** What the lab wrote, read-only: the call centre opens it to answer a caller. */
export function SampleResultDialog({
  sample,
  onClose,
}: {
  sample: { sampleType: string; results: unknown; patient: { name: string | null } | null } | null;
  onClose: () => void;
}) {
  if (!sample) return null;
  return (
    <FormDialog
      open
      readOnly
      title={`نتيجة ${sample.sampleType}`}
      description={sample.patient?.name ?? undefined}
      onClose={onClose}
      onSubmit={onClose}
    >
      <ResultList value={readResults(sample.results)} />
    </FormDialog>
  );
}

export function StudyReportDialog({
  study,
  onClose,
}: {
  study: { requestType: string; report: string | null; images: unknown; patient: { name: string | null } | null } | null;
  onClose: () => void;
}) {
  if (!study) return null;
  const images = imageLinks(study.images).length;
  return (
    <FormDialog
      open
      readOnly
      title={`تقرير ${study.requestType}`}
      description={study.patient?.name ?? undefined}
      onClose={onClose}
      onSubmit={onClose}
    >
      <p className="whitespace-pre-line rounded-xl border border-border p-3 text-sm text-foreground">
        {study.report?.trim() || "لم يُكتب التقرير بعد"}
      </p>
      {images > 0 ? <ImageLinks images={study.images} /> : <p className="text-xs text-muted-foreground">لا صور مرفقة</p>}
    </FormDialog>
  );
}
