"use client";

import { useMemo, useRef, useState } from "react";
import { FileImage, Trash2, Upload } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useAllRows } from "@/hooks/use-all-rows";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { PageHeader } from "@/components/data/crud-kit";
import { FormDialog } from "@/components/data/form-dialog";
import { SearchableSelect, type SelectOption } from "@/components/data/searchable-select";
import { LoadError } from "@/components/shared/load-error";
import { uploadFile } from "./upload-file";

/**
 * الترويسات — owner's answers #19 and #29: «الفورمة تحمل ترويسة المجمع واسم
 * الطبيب وتخصصه (وترفع وتدار من لوحة العمليات والأدمن)». A letterhead image
 * for a doctor or a complex; it prints at the top of their sheets — the
 * doctor's own first, else their complex's. Shared by the admin and operations.
 */

type Letterhead = { id: string; partnerId: string | null; complexId: string | null; ownerName: string | null; url: string };
type Option = { id: string; name: string };

export function LetterheadsScreen() {
  const { data, error, isLoading, refetch } = useDashboardData<{ letterheads: Letterhead[]; storageReady: boolean }>({
    url: "/api/letterheads",
  });
  const { data: doctors } = useAllRows<Option>({ url: "/api/partners", params: { type: "DOCTOR" } });
  const { data: complexes } = useAllRows<Option>({ url: "/api/complexes" });
  const [target, setTarget] = useState("");
  const [deleting, setDeleting] = useState<(Letterhead & { label: string }) | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const options = useMemo<SelectOption[]>(
    () => [
      ...(complexes ?? []).map((c) => ({ value: `complex:${c.id}`, label: c.name, hint: "مجمع" })),
      ...(doctors ?? []).map((d) => ({ value: `doctor:${d.id}`, label: d.name, hint: "طبيب" })),
    ],
    [complexes, doctors]
  );
  const rows = (data?.letterheads ?? []).map((l) => ({
    ...l,
    label: `${l.partnerId ? "طبيب" : "مجمع"}: ${l.ownerName ?? "—"}`,
  }));

  const { mutate: upload, isPending: busy } = useMutation(
    async (file: File) => {
      const [kind, id] = target.split(":");
      return uploadFile("/api/letterheads", file, { [kind === "doctor" ? "partnerId" : "complexId"]: id });
    },
    { successMessage: "رُفعت الترويسة", onSuccess: () => void refetch() }
  );

  const { mutate: remove, isPending: removing } = useMutation(
    async () => apiFetch(`/api/files/${deleting!.id}`, { method: "DELETE" }),
    {
      successMessage: "حُذفت الترويسة",
      onSuccess: () => {
        setDeleting(null);
        void refetch();
      },
    }
  );

  const ready = data?.storageReady ?? false;

  return (
    <div className="space-y-5">
      <PageHeader title="الترويسات" subtitle="ترويسة الطبيب أو المجمع — تُطبع أعلى الوصفات والطلبات" icon={FileImage} />
      {data && !ready ? (
        <p className="rounded-lg bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300">
          التخزين غير مفعّل بعد — يُفعَّل رفع الترويسات عند إضافة مفتاح التخزين.
        </p>
      ) : null}

      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-4">
        <div className="min-w-64 flex-1 text-sm">
          <label htmlFor="letterhead-target" className="mb-1 block font-medium text-foreground">
            لمن الترويسة
          </label>
          <SearchableSelect
            id="letterhead-target"
            value={target}
            options={options}
            onChange={setTarget}
            searchPlaceholder="ابحث باسم الطبيب أو المجمع..."
            emptyMessage="لا طبيب ولا مجمع بهذا الاسم"
          />
        </div>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void upload(f);
          }}
        />
        <button
          type="button"
          disabled={!ready || busy || !target}
          onClick={() => input.current?.click()}
          className="inline-flex h-11 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
        >
          <Upload size={14} aria-hidden /> {busy ? "جارٍ الرفع…" : "رفع صورة الترويسة"}
        </button>
        <p className="w-full text-xs text-muted-foreground">
          صورة JPG أو PNG بعرض الصفحة، حتى 10 ميغابايت — تحل محل الترويسة السابقة لنفس الجهة.
        </p>
      </div>

      {error && !data ? (
        <LoadError message="تعذّر تحميل الترويسات" onRetry={() => void refetch()} />
      ) : isLoading ? (
        <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">لا ترويسات مرفوعة بعد — تُطبع الوصفات بترويسة نصية من بيانات الطبيب والمجمع.</p>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2">
          {rows.map((l) => (
            <li key={l.id} className="space-y-2 rounded-xl border border-border bg-card p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="min-w-0 truncate text-sm font-medium text-foreground">{l.label}</p>
                <button
                  type="button"
                  onClick={() => setDeleting(l)}
                  aria-label={`حذف ترويسة ${l.ownerName ?? ""}`}
                  className="shrink-0 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 size={15} aria-hidden />
                </button>
              </div>
              <a href={l.url} target="_blank" rel="noopener">
                {/* eslint-disable-next-line @next/next/no-img-element -- served by our own file route */}
                <img src={l.url} alt={l.label} className="max-h-32 w-full rounded border border-border object-contain" />
              </a>
            </li>
          ))}
        </ul>
      )}

      <FormDialog
        open={deleting !== null}
        title="حذف الترويسة"
        description={`ستُطبع أوراق «${deleting?.ownerName ?? ""}» بترويسة نصية بعد الحذف. لا يمكن التراجع.`}
        submitLabel="حذف"
        submitTone="danger"
        onClose={() => setDeleting(null)}
        onSubmit={() => void remove()}
        isPending={removing}
      />
    </div>
  );
}
