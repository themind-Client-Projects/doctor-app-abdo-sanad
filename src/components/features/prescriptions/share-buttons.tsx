"use client";

import { useState } from "react";
import { FileDown, MessageCircle } from "lucide-react";
import { apiFetch } from "@/hooks/use-mutation";

/**
 * #29 — «تنزيل PDF» and «مشاركة الرابط/الملف عبر واتساب».
 *
 * PDF is the browser's own «حفظ بتنسيق PDF» from the print dialog. The sheet
 * is Arabic, right to left; the browser renders it exactly as on screen, which
 * a generated PDF would not without bundling and shaping an Arabic font. The
 * page's title becomes the file's name, so the saved file is named for the
 * document rather than «وريد».
 */
export function PdfButton({ fileName }: { fileName: string }) {
  return (
    <button
      type="button"
      onClick={() => {
        const previous = document.title;
        document.title = fileName;
        window.addEventListener("afterprint", () => (document.title = previous), { once: true });
        window.print();
      }}
      title="في نافذة الطباعة اختر «حفظ بتنسيق PDF»"
      className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent print:hidden"
    >
      <FileDown size={16} aria-hidden="true" />
      تنزيل PDF
    </button>
  );
}

/**
 * Opens WhatsApp addressed to the patient, with a link that opens this
 * document without signing in for 30 days (SHARE_LINK_DAYS). The link is minted
 * by the server on each press — the browser never holds the signing key.
 */
export function ShareWhatsAppButton({ prescriptionId, compact = false }: { prescriptionId: string; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const share = async () => {
    setBusy(true);
    setError(null);
    // Opened now, inside the click: a window opened after an `await` is
    // blocked as a pop-up by every mobile browser.
    const win = window.open("", "_blank");
    try {
      const { whatsappUrl } = await apiFetch<{ url: string; whatsappUrl: string }>(
        `/api/prescriptions/${prescriptionId}/share`,
        { method: "POST", body: "{}" }
      );
      if (win) win.location.href = whatsappUrl;
      else window.location.href = whatsappUrl;
    } catch (e) {
      win?.close();
      setError(e instanceof Error ? e.message : "تعذّر إنشاء رابط المشاركة");
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="inline-flex flex-col items-start print:hidden">
      <button
        type="button"
        onClick={() => void share()}
        disabled={busy}
        aria-label="مشاركة عبر واتساب"
        className={
          compact
            ? "inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-500/10 disabled:opacity-50"
            : "inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
        }
      >
        <MessageCircle size={compact ? 14 : 16} aria-hidden="true" />
        واتساب
      </button>
      {error ? <span className="mt-1 text-xs text-destructive">{error}</span> : null}
    </span>
  );
}
