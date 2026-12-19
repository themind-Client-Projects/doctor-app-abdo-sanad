"use client";

import { useState } from "react";
import { ImageIcon } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader } from "@/components/data/crud-kit";
import { PARTNER_TYPE_LABELS, labelOf } from "@/lib/labels";
import { formatDateTime } from "@/lib/format";

/**
 * اعتماد الصور — owner's answers #41 and #54. A provider's photo, location
 * photos and price list appear in the patient app only once approved here,
 * and an approved photo is what activating a provider requires.
 */

type Pending = {
  id: string;
  purpose: "PROFILE_PHOTO" | "LOCATION_PHOTO" | "PRICE_LIST";
  name: string;
  contentType: string;
  url: string;
  createdAt: string;
  partner: { id: string; name: string; type: string } | null;
};

const PURPOSE_LABEL: Record<Pending["purpose"], string> = {
  PROFILE_PHOTO: "صورة البروفايل",
  LOCATION_PHOTO: "صورة الموقع",
  PRICE_LIST: "قائمة الأسعار",
};

export default function FileReviewPage() {
  const { data, isLoading, error, refetch } = useDashboardData<{ files: Pending[]; storageReady: boolean }>({
    url: "/api/files/review",
  });
  const [rejecting, setRejecting] = useState<Pending | null>(null);
  const [note, setNote] = useState("");

  const { mutate: review, isPending } = useMutation(
    async (id: string, approve: boolean, reason?: string) =>
      apiFetch(`/api/files/${id}/review`, { method: "POST", body: JSON.stringify({ approve, ...(reason ? { note: reason } : {}) }) }),
    {
      successMessage: "تم",
      onSuccess: () => {
        setRejecting(null);
        setNote("");
        void refetch();
      },
    }
  );

  const files = data?.files ?? [];

  return (
    <div className="space-y-5">
      <PageHeader title="اعتماد الصور" subtitle="صور مقدمي الخدمة وقوائم أسعارهم — لا تظهر للمرضى قبل اعتمادها" icon={ImageIcon} />
      {!isLoading && data && !data.storageReady ? (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">التخزين غير مفعّل بعد — لن تصل صور حتى يُضاف مفتاح التخزين.</p>
      ) : null}
      {isLoading ? (
        <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>
      ) : error ? (
        <p className="text-sm text-destructive">تعذّر التحميل</p>
      ) : files.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">لا شيء بانتظار الاعتماد</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {files.map((f) => (
            <li key={f.id} className="space-y-2 rounded-xl border border-border bg-card p-3">
              {f.contentType === "application/pdf" ? (
                <a href={f.url} target="_blank" rel="noopener" className="flex h-40 items-center justify-center rounded-lg border border-border text-sm text-primary underline">
                  {f.name}
                </a>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element -- served by our own file route
                <img src={f.url} alt={f.name} className="h-40 w-full rounded-lg object-cover" />
              )}
              <div className="text-sm">
                <p className="font-medium text-foreground">
                  {PURPOSE_LABEL[f.purpose]} — {f.partner?.name ?? "—"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {f.partner ? labelOf(PARTNER_TYPE_LABELS, f.partner.type) : ""} · {formatDateTime(f.createdAt)}
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() => void review(f.id, true)}
                  className="flex-1 rounded-lg bg-emerald-600 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  اعتماد
                </button>
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() => setRejecting(f)}
                  className="flex-1 rounded-lg border border-destructive/40 py-1.5 text-xs font-medium text-destructive disabled:opacity-50"
                >
                  رفض
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <FormDialog
        open={rejecting !== null}
        title="رفض الملف"
        description={rejecting ? `${PURPOSE_LABEL[rejecting.purpose]} — ${rejecting.partner?.name ?? ""}` : ""}
        submitLabel="رفض"
        submitTone="danger"
        onClose={() => setRejecting(null)}
        onSubmit={() => rejecting && void review(rejecting.id, false, note.trim())}
        isPending={isPending}
      >
        <Field label="السبب" htmlFor="file-reject" hint="يراه مقدم الخدمة في لوحته">
          <textarea id="file-reject" rows={2} maxLength={300} className={fieldClass} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </FormDialog>
    </div>
  );
}
