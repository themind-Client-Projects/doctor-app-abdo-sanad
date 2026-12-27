"use client";

import { useRef, useState } from "react";
import { FileText, ImageIcon, Paperclip, Trash2, Upload } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { formatDate } from "@/lib/format";

/**
 * «زر رفع الملفات في لوحة الطبيب (داخل ملف المريض)» — owner's answer #30.
 *
 * PDF, JPG or PNG up to 10 MB. Seen by the doctor who uploaded it, the
 * patient, and the complex's sections that hold the patient; deleted only by
 * the doctor who uploaded it. The server decides all of that — this lists
 * what it returns and offers the upload when the caller may upload.
 */

type StoredFileRow = {
  id: string;
  name: string;
  contentType: string;
  size: number;
  url: string;
  uploadedBy: string | null;
  createdAt: string;
  canDelete: boolean;
};

const MAX_BYTES = 10 * 1024 * 1024;

export function PatientFilesPanel({ patientId, canUpload }: { patientId: string; canUpload: boolean }) {
  const { data, isLoading, error, refetch } = useDashboardData<{ files: StoredFileRow[]; storageReady: boolean }>({
    url: `/api/patients/${patientId}/files`,
  });
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** The file whose delete was pressed once: the second press deletes it. */
  const [confirming, setConfirming] = useState<string | null>(null);

  const upload = async (file: File) => {
    setProblem(null);
    if (file.size > MAX_BYTES) return setProblem("الحد الأقصى لحجم الملف 10 ميغابايت");
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`/api/patients/${patientId}/files`, { method: "POST", body: form });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setProblem(body?.error ?? "تعذّر رفع الملف");
      } else {
        await refetch();
      }
    } catch {
      setProblem("انقطع الاتصال — لم يُرفع الملف، حاول مرة أخرى");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch(`/api/files/${id}`, { method: "DELETE" });
      if (!res.ok) setProblem((await res.json().catch(() => null))?.error ?? "تعذّر حذف الملف");
      else await refetch();
    } catch {
      setProblem("انقطع الاتصال — لم يُحذف الملف، حاول مرة أخرى");
    } finally {
      setBusy(false);
    }
  };

  const files = data?.files ?? [];
  const ready = data?.storageReady ?? false;

  return (
    <section className="space-y-2 rounded-xl border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <Paperclip size={14} aria-hidden /> الملفات المرفوعة
        </p>
        {canUpload ? (
          <>
            <input
              ref={input}
              type="file"
              accept="application/pdf,image/jpeg,image/png"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void upload(f);
              }}
            />
            <button
              type="button"
              disabled={busy || !ready}
              onClick={() => input.current?.click()}
              title={ready ? "PDF أو صورة JPG/PNG — حتى 10 ميغابايت" : "التخزين غير مفعّل بعد"}
              className="tap inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              <Upload size={13} aria-hidden /> {busy ? "جارٍ الرفع…" : "رفع ملف"}
            </button>
          </>
        ) : null}
      </div>

      {canUpload && !ready && !isLoading ? (
        <p className="text-xs text-muted-foreground">رفع الملفات غير مفعّل بعد — يُفعَّل عند إضافة مفتاح التخزين.</p>
      ) : null}
      {problem ? <p className="text-xs text-destructive">{problem}</p> : null}

      {isLoading ? (
        <p className="text-xs text-muted-foreground">جارٍ التحميل…</p>
      ) : error ? (
        <p className="text-xs text-destructive">تعذّر تحميل الملفات</p>
      ) : files.length === 0 ? (
        <p className="text-xs text-muted-foreground">لا توجد ملفات مرفوعة لهذا المريض</p>
      ) : (
        <ul className="space-y-1.5">
          {files.map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-2.5 py-2 text-sm">
              <a href={f.url} target="_blank" rel="noopener" className="flex min-w-0 items-center gap-2 hover:underline">
                {f.contentType === "application/pdf" ? <FileText size={15} /> : <ImageIcon size={15} />}
                <span className="truncate">{f.name}</span>
              </a>
              <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                {f.uploadedBy ? <span>{f.uploadedBy}</span> : null}
                <span>{formatDate(f.createdAt)}</span>
                {f.canDelete ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => (confirming === f.id ? void remove(f.id) : setConfirming(f.id))}
                    onBlur={() => setConfirming(null)}
                    aria-label={confirming === f.id ? `تأكيد حذف ${f.name}` : `حذف ${f.name}`}
                    className="rounded p-1 text-destructive hover:bg-destructive/10 disabled:opacity-50"
                  >
                    {confirming === f.id ? "تأكيد الحذف" : <Trash2 size={13} />}
                  </button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
