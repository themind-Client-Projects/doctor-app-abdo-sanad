"use client";

import { useCallback, useState } from "react";
import { ImageIcon } from "lucide-react";
import Link from "next/link";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader } from "@/components/data/crud-kit";
import { LoadError } from "@/components/shared/load-error";
import { PARTNER_TYPE_LABELS, labelOf } from "@/lib/labels";
import { formatDateTime, formatNumber } from "@/lib/format";

/**
 * اعتماد الصور — owner's answers #41 and #54. A provider's photo, location
 * photos and price list appear in the patient app only once approved here,
 * and an approved photo is what activating a provider requires.
 */

type FileRow = {
  id: string;
  purpose: "PROFILE_PHOTO" | "LOCATION_PHOTO" | "PRICE_LIST";
  name: string;
  contentType: string;
  url: string;
  reviewNote: string | null;
  createdAt: string;
  partner: { id: string; name: string; type: string } | null;
};

const PURPOSE_LABEL: Record<FileRow["purpose"], string> = {
  PROFILE_PHOTO: "صورة البروفايل",
  LOCATION_PHOTO: "صورة الموقع",
  PRICE_LIST: "قائمة الأسعار",
};

const TABS = [
  { key: "PENDING", label: "بانتظار الاعتماد", empty: "لا شيء بانتظار الاعتماد" },
  { key: "APPROVED", label: "المعتمدة", empty: "لا صور معتمدة بعد" },
  { key: "REJECTED", label: "المرفوضة", empty: "لا صور مرفوضة" },
] as const;
type Tab = (typeof TABS)[number]["key"];

export default function FileReviewPage() {
  const [tab, setTab] = useState<Tab>("PENDING");
  const { data, isLoading, error, refetch } = useDashboardData<{ files: FileRow[]; total: number; storageReady: boolean }>({
    url: "/api/files/review",
    params: { status: tab },
  });
  const [rejecting, setRejecting] = useState<FileRow | null>(null);
  const [deleting, setDeleting] = useState<FileRow | null>(null);
  const [note, setNote] = useState("");

  // The reason belongs to one file: it was left in the box for the next one.
  const close = useCallback(() => {
    setRejecting(null);
    setDeleting(null);
    setNote("");
  }, []);
  const done = useCallback(() => {
    close();
    void refetch();
  }, [close, refetch]);

  const { mutate: approve, isPending: approving } = useMutation(
    async (id: string) => apiFetch(`/api/files/${id}/review`, { method: "POST", body: JSON.stringify({ approve: true }) }),
    { successMessage: "اعتُمد الملف — يظهر الآن في التطبيق", onSuccess: done }
  );
  const { mutate: reject, isPending: rejectPending } = useMutation(
    async () =>
      apiFetch(`/api/files/${rejecting!.id}/review`, {
        method: "POST",
        body: JSON.stringify({ approve: false, ...(note.trim() ? { note: note.trim() } : {}) }),
      }),
    { successMessage: "رُفض الملف", onSuccess: done }
  );
  const { mutate: remove, isPending: removing } = useMutation(
    async () => apiFetch(`/api/files/${deleting!.id}`, { method: "DELETE" }),
    { successMessage: "حُذف الملف", onSuccess: done }
  );

  const files = data?.files ?? [];
  const current = TABS.find((t) => t.key === tab)!;

  return (
    <div className="space-y-5">
      <PageHeader title="اعتماد الصور" subtitle="صور مقدمي الخدمة وقوائم أسعارهم — لا تظهر للمرضى قبل اعتمادها" icon={ImageIcon} />
      {data && !data.storageReady ? (
        <p className="rounded-lg bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300">
          التخزين غير مفعّل بعد — لن تصل صور حتى يُضاف مفتاح التخزين.
        </p>
      ) : null}

      <div role="tablist" aria-label="حالة الملفات" className="flex gap-1 rounded-xl border border-border bg-card p-1">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`flex-1 rounded-lg px-3 py-2 text-sm font-semibold transition-colors ${
              tab === t.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && !data ? (
        <LoadError message="تعذّر تحميل الصور" onRetry={() => void refetch()} />
      ) : isLoading ? (
        <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>
      ) : files.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">{current.empty}</p>
      ) : (
        <>
          {data && data.total > files.length ? (
            <p className="text-xs text-muted-foreground">
              يُعرض {formatNumber(files.length)} من {formatNumber(data.total)}
            </p>
          ) : null}
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {files.map((f) => (
              <li key={f.id} className="space-y-2 rounded-xl border border-border bg-card p-3">
                {/* Whole and openable: a price list cropped to a strip cannot be read, let alone approved. */}
                <a href={f.url} target="_blank" rel="noopener" className="block" title="فتح بالحجم الكامل">
                  {f.contentType === "application/pdf" ? (
                    <span className="flex h-40 items-center justify-center rounded-lg border border-border px-2 text-sm text-primary underline">
                      {f.name}
                    </span>
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element -- served by our own file route
                    <img src={f.url} alt={f.name} className="h-40 w-full rounded-lg bg-muted/40 object-contain" />
                  )}
                </a>
                <div className="text-sm">
                  <p className="font-medium text-foreground">
                    {PURPOSE_LABEL[f.purpose]} —{" "}
                    {f.partner ? (
                      <Link href={`/admin/partners/${f.partner.id}`} className="text-primary hover:underline">
                        {f.partner.name}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {f.partner ? `${labelOf(PARTNER_TYPE_LABELS, f.partner.type)} · ` : ""}
                    {formatDateTime(f.createdAt)}
                  </p>
                  {f.reviewNote ? <p className="text-xs text-destructive">السبب: {f.reviewNote}</p> : null}
                </div>
                {tab === "PENDING" ? (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={approving}
                      onClick={() => void approve(f.id)}
                      className="flex-1 rounded-lg bg-emerald-600 py-2 text-xs font-medium text-white disabled:opacity-50"
                    >
                      اعتماد
                    </button>
                    <button
                      type="button"
                      disabled={approving}
                      onClick={() => setRejecting(f)}
                      className="flex-1 rounded-lg border border-destructive/40 py-2 text-xs font-medium text-destructive disabled:opacity-50"
                    >
                      رفض
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setDeleting(f)}
                    className="w-full rounded-lg border border-destructive/40 py-2 text-xs font-medium text-destructive"
                  >
                    حذف
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      <FormDialog
        open={rejecting !== null}
        title="رفض الملف"
        description={rejecting ? `${PURPOSE_LABEL[rejecting.purpose]} — ${rejecting.partner?.name ?? ""}` : ""}
        submitLabel="رفض"
        submitTone="danger"
        onClose={close}
        onSubmit={() => void reject()}
        isPending={rejectPending}
      >
        <Field label="السبب" htmlFor="file-reject" hint="يراه مقدم الخدمة في لوحته">
          <textarea
            id="file-reject"
            rows={3}
            maxLength={300}
            className={`${fieldClass} h-auto py-2.5`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
      </FormDialog>

      <FormDialog
        open={deleting !== null}
        title="حذف الملف"
        description={
          deleting
            ? `${PURPOSE_LABEL[deleting.purpose]} لـ «${deleting.partner?.name ?? "—"}»${tab === "APPROVED" ? " — تختفي من التطبيق فوراً" : ""}. لا يمكن التراجع.`
            : ""
        }
        submitLabel="حذف"
        submitTone="danger"
        onClose={close}
        onSubmit={() => void remove()}
        isPending={removing}
      />
    </div>
  );
}
