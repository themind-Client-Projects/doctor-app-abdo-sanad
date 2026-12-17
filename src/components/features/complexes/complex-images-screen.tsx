"use client";

import { useState } from "react";
import { ImageIcon } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { PageHeader } from "@/components/data/crud-kit";
import { fieldClass } from "@/components/data/form-dialog";
import { LoadError } from "@/components/shared/load-error";

/**
 * صور المجمعات — the picture on each complex card in the patient app's
 * «المراكز والمجمعات المشتركة» tab (owner's answer #48). Kept up to date from
 * the owner's or an employee's dashboard (the user's request, 2026-12-17).
 *
 * A LINK to the image, not an upload: no file storage is configured, so a
 * file could not be kept anywhere. The same approach the banners use — a path
 * under /public or an https:// address. When storage lands, an upload can
 * return a URL into this same field.
 */

type Complex = { id: string; name: string; imageUrl: string | null };

export function ComplexImagesScreen() {
  const { data, isLoading, error, refetch } = useDashboardData<Complex[]>({ url: "/api/complexes", params: { limit: "100" } });

  return (
    <div className="space-y-5">
      <PageHeader
        title="صور المجمعات"
        subtitle="الصورة التي تظهر على بطاقة المجمع في تطبيق المريض — رابط صورة"
        icon={ImageIcon}
      />
      {error ? (
        <LoadError message="تعذّر تحميل المجمعات" onRetry={() => void refetch()} />
      ) : isLoading ? (
        <p className="text-sm text-muted-foreground">جارِ التحميل...</p>
      ) : (data ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground">لا مجمعات بعد</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {(data ?? []).map((c) => (
            <ComplexImageRow key={c.id} complex={c} onSaved={() => void refetch()} />
          ))}
        </div>
      )}
    </div>
  );
}

function ComplexImageRow({ complex, onSaved }: { complex: Complex; onSaved: () => void }) {
  const [url, setUrl] = useState(complex.imageUrl ?? "");
  const { mutate: save, isPending } = useMutation(
    async () =>
      apiFetch(`/api/complexes/${complex.id}`, {
        method: "PATCH",
        body: JSON.stringify({ imageUrl: url.trim() || null }),
      }),
    { successMessage: "حُفظت الصورة", onSuccess: onSaved }
  );
  const changed = (complex.imageUrl ?? "") !== url.trim();

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card">
      <div className="relative h-28 bg-gradient-to-br from-primary/70 to-emerald-500/60">
        {url.trim() ? (
          // eslint-disable-next-line @next/next/no-img-element -- an admin-supplied URL, not a known host
          <img src={url.trim()} alt={complex.name} className="h-full w-full object-cover" />
        ) : null}
        <div className="absolute inset-0 bg-gradient-to-t from-gray-900/70 to-transparent" />
        <p className="absolute bottom-2 right-3 text-sm font-bold text-white">{complex.name}</p>
      </div>
      <form
        className="flex gap-2 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          aria-label={`رابط صورة ${complex.name}`}
          className={`${fieldClass} flex-1`}
          dir="ltr"
          placeholder="https://… أو /images/…"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button
          type="submit"
          disabled={!changed || isPending}
          className="rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50"
        >
          حفظ
        </button>
      </form>
    </div>
  );
}
