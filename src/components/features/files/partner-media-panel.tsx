"use client";

import { useRef, useState } from "react";
import { ImagePlus, Trash2 } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { Pill, type PillTone } from "@/components/data/crud-kit";
import { FormDialog } from "@/components/data/form-dialog";
import { LoadError } from "@/components/shared/load-error";
import { uploadFile } from "./upload-file";

/**
 * A provider's photo, location photos and price list, put up by the owner.
 *
 * Activating a provider needs an approved photo (#41), and one still waiting
 * has no login to upload it with.
 */

type Purpose = "PROFILE_PHOTO" | "LOCATION_PHOTO" | "PRICE_LIST";
type Media = {
  id: string;
  purpose: Purpose;
  name: string;
  contentType: string;
  status: "APPROVED" | "PENDING" | "REJECTED";
  reviewNote: string | null;
  url: string;
};

const STATUS: Record<Media["status"], { label: string; tone: PillTone }> = {
  APPROVED: { label: "معتمدة — ظاهرة في التطبيق", tone: "positive" },
  PENDING: { label: "بانتظار الاعتماد", tone: "warning" },
  REJECTED: { label: "مرفوضة", tone: "danger" },
};

const SLOTS: { purpose: Purpose; title: string; hint: string; accept: string }[] = [
  { purpose: "PROFILE_PHOTO", title: "صورة البروفايل", hint: "شرط لتفعيل الحساب — صورة شخصية، أو شعار/واجهة للمختبر والصيدلية والأشعة", accept: "image/jpeg,image/png" },
  { purpose: "LOCATION_PHOTO", title: "صور الموقع / العيادة", hint: "حتى 5 صور", accept: "image/jpeg,image/png" },
  { purpose: "PRICE_LIST", title: "قائمة الأسعار", hint: "صورة أو PDF", accept: "application/pdf,image/jpeg,image/png" },
];

export function PartnerMediaPanel({ partnerId }: { partnerId: string }) {
  const url = `/api/partners/${partnerId}/media`;
  const { data, isLoading, error, refetch } = useDashboardData<{
    files: Media[];
    maxLocationPhotos: number;
    storageReady: boolean;
  }>({ url });
  const [deleting, setDeleting] = useState<Media | null>(null);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});

  const { mutate: upload, isPending: uploading } = useMutation(
    async (purpose: Purpose, file: File) => uploadFile(url, file, { purpose }),
    { successMessage: "رُفعت واعتُمدت", onSuccess: () => void refetch() }
  );
  const { mutate: review, isPending: reviewing } = useMutation(
    async (id: string) => apiFetch(`/api/files/${id}/review`, { method: "POST", body: JSON.stringify({ approve: true }) }),
    { successMessage: "اعتُمدت", onSuccess: () => void refetch() }
  );
  const { mutate: remove, isPending: removing } = useMutation(
    async () => apiFetch(`/api/files/${deleting!.id}`, { method: "DELETE" }),
    {
      successMessage: "حُذف الملف",
      onSuccess: () => {
        setDeleting(null);
        void refetch();
      },
    }
  );

  if (error && !data) return <LoadError message="تعذّر تحميل الصور" onRetry={() => void refetch()} />;
  if (isLoading || !data) return <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>;

  return (
    <div className="space-y-6">
      {!data.storageReady ? (
        <p className="rounded-lg bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300">
          التخزين غير مفعّل بعد — يُفعَّل الرفع عند إضافة مفتاح التخزين.
        </p>
      ) : null}
      {SLOTS.map((slot) => {
        const files = data.files.filter((f) => f.purpose === slot.purpose);
        const full =
          slot.purpose === "LOCATION_PHOTO" &&
          files.filter((f) => f.status !== "REJECTED").length >= data.maxLocationPhotos;
        return (
          <section key={slot.purpose} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-foreground">{slot.title}</h3>
                <p className="text-xs text-muted-foreground">{slot.hint}</p>
              </div>
              <input
                ref={(el) => {
                  inputs.current[slot.purpose] = el;
                }}
                type="file"
                accept={slot.accept}
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void upload(slot.purpose, f);
                }}
              />
              <button
                type="button"
                disabled={!data.storageReady || uploading || full}
                onClick={() => inputs.current[slot.purpose]?.click()}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-border px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
              >
                <ImagePlus size={15} aria-hidden /> {uploading ? "جارٍ الرفع…" : "رفع"}
              </button>
            </div>
            {files.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border py-5 text-center text-sm text-muted-foreground">
                لا شيء مرفوع
              </p>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {files.map((f) => (
                  <li key={f.id} className="space-y-2 rounded-xl border border-border p-2">
                    <a href={f.url} target="_blank" rel="noopener" className="block" title="فتح بالحجم الكامل">
                      {f.contentType === "application/pdf" ? (
                        <span className="flex h-32 items-center justify-center rounded-lg border border-border px-2 text-sm text-primary underline">
                          {f.name}
                        </span>
                      ) : (
                        // eslint-disable-next-line @next/next/no-img-element -- served by our own file route
                        <img src={f.url} alt={f.name} className="h-32 w-full rounded-lg object-contain" />
                      )}
                    </a>
                    <div className="flex items-center justify-between gap-2">
                      <Pill tone={STATUS[f.status].tone}>{STATUS[f.status].label}</Pill>
                      <span className="flex items-center gap-1">
                        {f.status === "PENDING" ? (
                          <button
                            type="button"
                            disabled={reviewing}
                            onClick={() => void review(f.id)}
                            className="rounded-lg px-2 py-1 text-xs font-medium text-emerald-600 hover:bg-emerald-500/10 disabled:opacity-50 dark:text-emerald-400"
                          >
                            اعتماد
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => setDeleting(f)}
                          aria-label={`حذف ${f.name}`}
                          className="rounded-lg p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        >
                          <Trash2 size={14} aria-hidden />
                        </button>
                      </span>
                    </div>
                    {f.reviewNote ? <p className="text-xs text-muted-foreground">{f.reviewNote}</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}

      <FormDialog
        open={deleting !== null}
        title="حذف الملف"
        description={`سيُحذف «${deleting?.name ?? ""}» ويختفي من التطبيق إن كان معتمداً. لا يمكن التراجع.`}
        submitLabel="حذف"
        submitTone="danger"
        onClose={() => setDeleting(null)}
        onSubmit={() => void remove()}
        isPending={removing}
      />
    </div>
  );
}
