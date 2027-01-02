"use client";

import { useState } from "react";
import { MessageCircle } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { Field, fieldClass } from "@/components/data/form-dialog";

/** رقم الدعم — where «شحن المحفظة» and «مركز المساعدة» in the patient app lead. */
export function SupportNumberCard() {
  const { data, isLoading, error, refetch } = useDashboardData<{ whatsapp: string | null }>({
    url: "/api/settings/support",
  });
  // null until edited, so a slow load cannot overwrite what is being typed.
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? data?.whatsapp ?? "";

  const { mutate: save, isPending } = useMutation(
    async () => apiFetch("/api/settings/support", { method: "PUT", body: JSON.stringify({ whatsapp: value }) }),
    {
      successMessage: "تم حفظ رقم الدعم",
      onSuccess: () => {
        setDraft(null);
        void refetch();
      },
    }
  );

  return (
    <section className="rounded-2xl border border-border bg-card p-4">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-foreground">
        <MessageCircle size={16} className="text-primary" aria-hidden="true" /> رقم واتساب الدعم
      </h2>
      {error ? <p className="mb-2 text-xs text-destructive">تعذّر تحميل الرقم الحالي</p> : null}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex-1">
          <Field
            label="الرقم"
            htmlFor="support-whatsapp"
            hint={
              !isLoading && !data?.whatsapp
                ? "لم يُحدَّد رقم بعد — زر شحن المحفظة و«مركز المساعدة» مخفيان عن المرضى"
                : "يظهر للمرضى في «محفظتي» لشحن الرصيد، وفي «مركز المساعدة» و«حول التطبيق»"
            }
          >
            <input
              id="support-whatsapp"
              className={fieldClass}
              dir="ltr"
              inputMode="tel"
              placeholder="07XXXXXXXXX"
              value={value}
              onChange={(e) => setDraft(e.target.value)}
              disabled={isLoading}
            />
          </Field>
        </div>
        <button
          type="button"
          onClick={() => void save()}
          disabled={isPending || draft === null}
          className="h-10 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
        >
          {isPending ? "جارٍ الحفظ…" : "حفظ"}
        </button>
      </div>
    </section>
  );
}
