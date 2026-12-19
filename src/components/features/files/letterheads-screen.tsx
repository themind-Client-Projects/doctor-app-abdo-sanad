"use client";

import { useMemo, useRef, useState } from "react";
import { FileImage, Upload } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { PageHeader } from "@/components/data/crud-kit";
import { fieldClass } from "@/components/data/form-dialog";

/**
 * الترويسات — owner's answers #19 and #29: «الفورمة تحمل ترويسة المجمع واسم
 * الطبيب وتخصصه (وترفع وتدار من لوحة العمليات والأدمن)». A letterhead image
 * for a doctor or a complex; it prints at the top of their sheets — the
 * doctor's own first, else their complex's. Shared by the admin and operations.
 */

type Letterhead = { id: string; partnerId: string | null; complexId: string | null; url: string; name: string };
type Option = { id: string; name: string };

export function LetterheadsScreen() {
  const { data, refetch } = useDashboardData<{ letterheads: Letterhead[]; storageReady: boolean }>({ url: "/api/letterheads" });
  const { data: doctors } = useDashboardData<Option[]>({ url: "/api/partners", params: { type: "DOCTOR", limit: "100" } });
  const { data: complexes } = useDashboardData<{ id: string; name: string }[]>({ url: "/api/complexes", params: { limit: "100" } });
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const rows = useMemo(() => {
    const list = data?.letterheads ?? [];
    const name = (l: Letterhead) =>
      l.partnerId
        ? `طبيب: ${(doctors ?? []).find((d) => d.id === l.partnerId)?.name ?? "—"}`
        : `مجمع: ${(complexes ?? []).find((c) => c.id === l.complexId)?.name ?? "—"}`;
    return list.map((l) => ({ ...l, label: name(l) }));
  }, [data, doctors, complexes]);

  const upload = async (file: File) => {
    setProblem(null);
    const [kind, id] = target.split(":");
    if (!id) return setProblem("اختر الطبيب أو المجمع أولاً");
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append(kind === "doctor" ? "partnerId" : "complexId", id);
      const res = await fetch("/api/letterheads", { method: "POST", body: form });
      if (!res.ok) setProblem((await res.json().catch(() => null))?.error ?? "تعذّر الرفع");
      else await refetch();
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  const ready = data?.storageReady ?? false;

  return (
    <div className="space-y-5">
      <PageHeader title="الترويسات" subtitle="ترويسة الطبيب أو المجمع — تُطبع أعلى الوصفات والطلبات" icon={FileImage} />
      {data && !ready ? (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">التخزين غير مفعّل بعد — يُفعَّل رفع الترويسات عند إضافة مفتاح التخزين.</p>
      ) : null}

      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-4">
        <label className="min-w-64 flex-1 text-sm">
          <span className="mb-1 block font-medium text-foreground">لمن الترويسة</span>
          <select className={fieldClass} value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">— اختر —</option>
            <optgroup label="المجمعات">
              {(complexes ?? []).map((c) => (
                <option key={c.id} value={`complex:${c.id}`}>{c.name}</option>
              ))}
            </optgroup>
            <optgroup label="الأطباء">
              {(doctors ?? []).map((d) => (
                <option key={d.id} value={`doctor:${d.id}`}>{d.name}</option>
              ))}
            </optgroup>
          </select>
        </label>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(f);
          }}
        />
        <button
          type="button"
          disabled={!ready || busy || !target}
          onClick={() => input.current?.click()}
          className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
        >
          <Upload size={14} /> {busy ? "جارٍ الرفع…" : "رفع صورة الترويسة"}
        </button>
        <p className="w-full text-xs text-muted-foreground">صورة JPG أو PNG بعرض الصفحة — تحل محل الترويسة السابقة لنفس الجهة.</p>
        {problem ? <p className="w-full text-sm text-destructive">{problem}</p> : null}
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">لا ترويسات مرفوعة بعد — تُطبع الوصفات بترويسة نصية من بيانات الطبيب والمجمع.</p>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2">
          {rows.map((l) => (
            <li key={l.id} className="space-y-2 rounded-xl border border-border bg-card p-3">
              <p className="text-sm font-medium text-foreground">{l.label}</p>
              {/* eslint-disable-next-line @next/next/no-img-element -- served by our own file route */}
              <img src={l.url} alt={l.label} className="max-h-32 w-full rounded border border-border object-contain" />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
