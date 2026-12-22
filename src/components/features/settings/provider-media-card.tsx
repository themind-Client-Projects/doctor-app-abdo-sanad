"use client";

import { useRef, useState } from "react";
import { ImagePlus, Trash2 } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { Pill, type PillTone } from "@/components/data/crud-kit";

/**
 * صوري وقائمة الأسعار — owner's answers #41 and #54: «يرفعها المزوّد من لوحته
 * (بحد أقصى 5 صور للموقع/العيادة + صورة البروفايل + قائمة الأسعار)، ولا تظهر
 * في التطبيق إلا بعد اعتمادها من الأدمن». The photo is also what the admin
 * approves to activate the account (#41).
 */

type Media = {
  id: string;
  purpose: "PROFILE_PHOTO" | "LOCATION_PHOTO" | "PRICE_LIST";
  name: string;
  contentType: string;
  status: "APPROVED" | "PENDING" | "REJECTED";
  reviewNote: string | null;
  url: string;
};

const STATUS: Record<Media["status"], { label: string; tone: PillTone }> = {
  APPROVED: { label: "معتمدة — ظاهرة في التطبيق", tone: "positive" },
  PENDING: { label: "بانتظار اعتماد الإدارة", tone: "warning" },
  REJECTED: { label: "مرفوضة", tone: "danger" },
};

const SLOTS: { purpose: Media["purpose"]; title: string; hint: string; accept: string }[] = [
  { purpose: "PROFILE_PHOTO", title: "صورة البروفايل", hint: "صورة شخصية واضحة، أو شعار/واجهة للمختبر والصيدلية والأشعة", accept: "image/jpeg,image/png" },
  { purpose: "LOCATION_PHOTO", title: "صور الموقع / العيادة", hint: "حتى 5 صور", accept: "image/jpeg,image/png" },
  { purpose: "PRICE_LIST", title: "قائمة الأسعار", hint: "صورة أو PDF", accept: "application/pdf,image/jpeg,image/png" },
];

export function ProviderMediaCard() {
  const { data, isLoading, error, refetch } = useDashboardData<{
    files: Media[];
    maxLocationPhotos: number;
    storageReady: boolean;
  }>({ url: "/api/dashboard/media" });
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** The file whose delete was pressed once: the second press deletes it. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});

  const upload = async (purpose: Media["purpose"], file: File) => {
    setProblem(null);
    if (file.size > 10 * 1024 * 1024) return setProblem("الحد الأقصى لحجم الملف 10 ميغابايت");
    setBusy(purpose);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("purpose", purpose);
      const res = await fetch("/api/dashboard/media", { method: "POST", body: form });
      if (!res.ok) setProblem((await res.json().catch(() => null))?.error ?? "تعذّر رفع الملف");
      else await refetch();
    } catch {
      setProblem("انقطع الاتصال — لم يُرفع الملف، حاول مرة أخرى");
    } finally {
      setBusy(null);
      const el = inputs.current[purpose];
      if (el) el.value = "";
    }
  };

  const remove = async (id: string) => {
    setBusy(id);
    setProblem(null);
    try {
      const res = await fetch(`/api/files/${id}`, { method: "DELETE" });
      if (!res.ok) setProblem((await res.json().catch(() => null))?.error ?? "تعذّر الحذف");
      else await refetch();
    } catch {
      setProblem("انقطع الاتصال — لم يُحذف الملف، حاول مرة أخرى");
    } finally {
      setBusy(null);
    }
  };

  const files = data?.files ?? [];
  const ready = data?.storageReady ?? false;

  return (
    <section className="space-y-4 rounded-2xl border border-border bg-card p-5">
      <div>
        <h2 className="text-base font-semibold text-foreground">صوري وقائمة الأسعار</h2>
        <p className="text-sm text-muted-foreground">تظهر في تطبيق المرضى بعد اعتمادها من الإدارة</p>
      </div>
      {!isLoading && !ready ? (
        <p className="rounded-lg bg-amber-50 p-2.5 text-xs text-amber-800">رفع الصور غير مفعّل بعد — يُفعَّل عند إضافة مفتاح التخزين.</p>
      ) : null}
      {problem ? <p className="text-sm text-destructive">{problem}</p> : null}
      {error ? <p className="text-sm text-destructive">تعذّر التحميل</p> : null}

      {SLOTS.map((slot) => {
        const mine = files.filter((f) => f.purpose === slot.purpose && f.status !== "REJECTED");
        const rejected = files.filter((f) => f.purpose === slot.purpose && f.status === "REJECTED").slice(0, 1);
        const full = slot.purpose === "LOCATION_PHOTO" && mine.length >= (data?.maxLocationPhotos ?? 5);
        return (
          <div key={slot.purpose} className="space-y-2 border-t border-border pt-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-sm font-medium text-foreground">{slot.title}</p>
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
                  if (f) void upload(slot.purpose, f);
                }}
              />
              <button
                type="button"
                disabled={!ready || busy !== null || full}
                onClick={() => inputs.current[slot.purpose]?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                <ImagePlus size={13} aria-hidden /> {busy === slot.purpose ? "جارٍ الرفع…" : full ? "اكتمل العدد" : "رفع"}
              </button>
            </div>
            {[...mine, ...rejected].length > 0 ? (
              <ul className="flex flex-wrap gap-3">
                {[...mine, ...rejected].map((f) => (
                  <li key={f.id} className="w-36 space-y-1">
                    {f.contentType === "application/pdf" ? (
                      <a href={f.url} target="_blank" rel="noopener" className="flex h-24 items-center justify-center rounded-lg border border-border text-xs text-primary underline">
                        {f.name}
                      </a>
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element -- served by our own file route
                      <img src={f.url} alt={slot.title} className="h-24 w-full rounded-lg border border-border object-cover" />
                    )}
                    <Pill tone={STATUS[f.status].tone}>{STATUS[f.status].label}</Pill>
                    {f.status === "REJECTED" && f.reviewNote ? <p className="text-xs text-muted-foreground">{f.reviewNote}</p> : null}
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => (confirming === f.id ? void remove(f.id) : setConfirming(f.id))}
                      onBlur={() => setConfirming(null)}
                      className="flex items-center gap-1 text-xs text-destructive hover:underline disabled:opacity-50"
                    >
                      <Trash2 size={12} /> {confirming === f.id ? "تأكيد الحذف" : "حذف"}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
