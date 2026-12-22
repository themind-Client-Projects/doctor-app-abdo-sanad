"use client";

import { useEffect, useState } from "react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { Field, fieldClass } from "@/components/data/form-dialog";
import { formatCurrency } from "@/lib/format";

/**
 * أسعاري — owner's answer #44: the patient is shown the consultation price
 * «المحدد مسبقاً من قِبل الطبيب». Empty means the platform's price applies.
 */
type Prices = {
  inPersonPrice: number | null;
  onlinePrice: number | null;
  minimums: { inPerson: number | null; online: number | null };
};

export function DoctorPricesCard() {
  const { data, isLoading, error, refetch } = useDashboardData<Prices>({ url: "/api/dashboard/doctor-prices" });
  const [inPerson, setInPerson] = useState("");
  const [online, setOnline] = useState("");

  useEffect(() => {
    if (!data) return;
    setInPerson(data.inPersonPrice === null ? "" : String(data.inPersonPrice));
    setOnline(data.onlinePrice === null ? "" : String(data.onlinePrice));
  }, [data]);

  // «٢٥٠٠٠» and «25,000» are how the price is written on an Arabic keyboard; both
  // only greyed the button out, with nothing to say why.
  const digits = (v: string) => v.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[,٬،\s]/g, "");
  const parse = (v: string) => (digits(v) === "" ? null : Number(digits(v)));
  const valid = [inPerson, online].every((v) => {
    const n = parse(v);
    return n === null || (Number.isFinite(n) && n > 0);
  });

  const { mutate: save, isPending } = useMutation(
    async () =>
      apiFetch("/api/dashboard/doctor-prices", {
        method: "PATCH",
        body: JSON.stringify({ inPersonPrice: parse(inPerson), onlinePrice: parse(online) }),
      }),
    { successMessage: "حُفظت أسعارك", onSuccess: () => void refetch() }
  );

  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <h2 className="mb-1 text-base font-semibold text-foreground">أسعاري</h2>
      <p className="mb-4 text-xs text-muted-foreground">
        السعر الذي يراه المريض ويوافق عليه عند الحجز. اتركه فارغاً ليُطبَّق سعر المنصة.
      </p>
      {error ? (
        <p className="text-sm text-destructive">
          تعذّر تحميل أسعارك —{" "}
          <button type="button" className="underline" onClick={() => void refetch()}>
            إعادة المحاولة
          </button>
        </p>
      ) : isLoading ? (
        <p className="text-sm text-muted-foreground">جارِ التحميل...</p>
      ) : (
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field
            label="الكشفية (حضوري)"
            htmlFor="price-in-person"
            hint={data?.minimums.inPerson ? `لا تقل عن ${formatCurrency(data.minimums.inPerson)}` : "د.ع"}
          >
            <input id="price-in-person" inputMode="numeric" className={fieldClass} value={inPerson} onChange={(e) => setInPerson(e.target.value)} />
          </Field>
          <Field
            label="الاستشارة (أونلاين)"
            htmlFor="price-online"
            hint={data?.minimums.online ? `لا تقل عن ${formatCurrency(data.minimums.online)}` : "د.ع"}
          >
            <input id="price-online" inputMode="numeric" className={fieldClass} value={online} onChange={(e) => setOnline(e.target.value)} />
          </Field>
          <div className="sm:col-span-2">
            {!valid ? (
              <p role="alert" className="mb-2 text-xs text-destructive">
                اكتب السعر رقماً أكبر من صفر، أو اتركه فارغاً
              </p>
            ) : null}
            <button
              type="submit"
              disabled={!valid || isPending}
              className="h-10 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              حفظ الأسعار
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
