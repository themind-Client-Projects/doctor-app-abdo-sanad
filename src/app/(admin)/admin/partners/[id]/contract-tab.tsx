"use client";

import { useState } from "react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { STALE_TIME } from "@/lib/request-cache";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { Pill } from "@/components/data/crud-kit";
import { SERVICE_TYPE_KEYS, SERVICE_TYPE_LABELS, labelOf } from "@/lib/labels";
import { formatCurrency, formatDate } from "@/lib/format";
import { dayInputFromNow, dayInputOf, windowEndIso, windowStartIso } from "@/lib/date-window";
import { CONTRACT_STATE_LABELS, CONTRACT_STATE_TONES, contractState } from "../contract-state";

// إدارة العقود (req L199-209) — start, end, services, governorates, hours,
// minimum prices, terms. The percentages are the «النسب» tab: they are versioned
// and are changed one service at a time.

export type Contract = {
  id: string;
  startDate: string;
  endDate: string;
  services: string[];
  governorates: string[];
  workHours: { start?: string; end?: string } | null;
  minPrices: Record<string, number>;
  terms: string | null;
  isActive: boolean;
  commissionRules: {
    id: string;
    serviceType: string;
    partnerShare: number;
    complexShare: number;
    waridShare: number;
    nurseShare: number;
    driverShare: number;
    referralShare: number;
  }[];
};

type Form = {
  start: string;
  end: string;
  services: string[];
  governorates: string[];
  hoursFrom: string;
  hoursTo: string;
  minPrices: Record<string, string>;
  terms: string;
  isActive: boolean;
};

const blank = (): Form => ({
  start: dayInputFromNow(0),
  end: plusYear(dayInputFromNow(0)),
  services: [],
  governorates: [],
  hoursFrom: "",
  hoursTo: "",
  minPrices: {},
  terms: "",
  isActive: true,
});

const seedOf = (c: Contract): Form => ({
  start: dayInputOf(c.startDate),
  end: dayInputOf(c.endDate),
  services: c.services ?? [],
  governorates: c.governorates ?? [],
  hoursFrom: c.workHours?.start ?? "",
  hoursTo: c.workHours?.end ?? "",
  minPrices: Object.fromEntries(Object.entries(c.minPrices ?? {}).map(([k, v]) => [k, String(v)])),
  terms: c.terms ?? "",
  isActive: c.isActive,
});

/** The same day next year; the 29th of February becomes the 1st of March. */
function plusYear(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y + 1, m - 1, d)).toISOString().slice(0, 10);
}

export function ContractTab({
  partnerId,
  contract,
  onSaved,
  readOnly,
}: {
  partnerId: string;
  contract: Contract | null;
  onSaved: () => void;
  readOnly: boolean;
}) {
  const [mode, setMode] = useState<"edit" | "renew" | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const { data: governorates } = useDashboardData<{ id: string; name: string }[]>({
    url: "/api/governorates",
    staleTime: STALE_TIME.reference,
    params: { activeOnly: "true" },
  });

  const { mutate: save, isPending } = useMutation(
    async () =>
      apiFetch(`/api/partners/${partnerId}/contract`, {
        method: "PUT",
        body: JSON.stringify({
          // A date nobody touched goes back exactly as it was stored.
          startDate: contract && form.start === dayInputOf(contract.startDate) ? contract.startDate : windowStartIso(form.start),
          endDate: contract && form.end === dayInputOf(contract.endDate) ? contract.endDate : windowEndIso(form.end),
          services: form.services,
          governorates: form.governorates,
          workHours: form.hoursFrom && form.hoursTo ? { start: form.hoursFrom, end: form.hoursTo } : null,
          minPrices: Object.fromEntries(
            Object.entries(form.minPrices)
              .filter(([, v]) => v.trim() !== "")
              .map(([key, v]) => [key, Number(v)])
          ),
          terms: form.terms.trim() || null,
          isActive: form.isActive,
        }),
      }),
    {
      successMessage: mode === "renew" ? "جُدّد العقد" : contract ? "حُفظ العقد" : "أُنشئ العقد",
      onSuccess: () => {
        setMode(null);
        onSaved();
      },
    }
  );

  const open = (next: "edit" | "renew") => {
    const seeded = contract ? seedOf(contract) : blank();
    if (next === "renew") {
      // From today when it has already lapsed, or a year added to an old date
      // would leave it still expired.
      const today = dayInputFromNow(0);
      seeded.end = plusYear(seeded.end > today ? seeded.end : today);
      seeded.isActive = true;
    }
    setForm(seeded);
    setMode(next);
  };

  const halfHours = Boolean(form.hoursFrom) !== Boolean(form.hoursTo);
  const badPrice = Object.values(form.minPrices).some((v) => v.trim() !== "" && !(Number(v) > 0));
  // A minimum can exist for a service the contract does not list; dropping it on
  // save would quietly lower a floor the price engine is enforcing.
  const priced = [...new Set([...form.services, ...Object.keys(form.minPrices)])];
  const invalid = !form.start || !form.end || form.end <= form.start || halfHours || badPrice;
  const toggle = (key: "services" | "governorates", value: string) =>
    setForm((f) => {
      const on = f[key].includes(value);
      const next = { ...f, [key]: on ? f[key].filter((x) => x !== value) : [...f[key], value] };
      if (key === "services" && on) {
        next.minPrices = Object.fromEntries(Object.entries(f.minPrices).filter(([k]) => k !== value));
      }
      return next;
    });

  const state = contractState(contract);
  const allGovernorates = [...new Set([...(governorates ?? []).map((g) => g.name), ...form.governorates])];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
          العقد
          <Pill tone={CONTRACT_STATE_TONES[state]}>{CONTRACT_STATE_LABELS[state]}</Pill>
        </h2>
        {readOnly ? null : (
          <div className="flex gap-2">
            {contract ? (
              <button type="button" onClick={() => open("renew")} className={secondary}>
                تجديد سنة
              </button>
            ) : null}
            <button type="button" onClick={() => open("edit")} className={primary}>
              {contract ? "تعديل العقد" : "إنشاء عقد"}
            </button>
          </div>
        )}
      </div>

      {state === "expired" || state === "none" || state === "inactive" ? (
        <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          بلا عقد فعّال لا تُسوّى طلبات هذا الشريك ولا تصل حصته إلى محفظته.
        </p>
      ) : null}

      {contract ? (
        <dl className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Item label="تاريخ البداية">{formatDate(contract.startDate)}</Item>
          <Item label="تاريخ الانتهاء">{formatDate(contract.endDate)}</Item>
          <Item label="الخدمات">
            {contract.services?.length ? contract.services.map((s) => labelOf(SERVICE_TYPE_LABELS, s)).join("، ") : "—"}
          </Item>
          <Item label="المحافظات">{contract.governorates?.length ? contract.governorates.join("، ") : "كل المحافظات"}</Item>
          <Item label="ساعات العمل">
            {contract.workHours?.start && contract.workHours?.end ? (
              <span dir="ltr">
                {contract.workHours.start} – {contract.workHours.end}
              </span>
            ) : (
              "—"
            )}
          </Item>
          <Item label="الحد الأدنى للأسعار">
            {Object.keys(contract.minPrices ?? {}).length > 0
              ? Object.entries(contract.minPrices)
                  .map(([s, v]) => `${labelOf(SERVICE_TYPE_LABELS, s)}: ${formatCurrency(v)}`)
                  .join("، ")
              : "—"}
          </Item>
          <div className="md:col-span-2">
            <Item label="شروط العقد">
              <span className="whitespace-pre-wrap">{contract.terms || "—"}</span>
            </Item>
          </div>
        </dl>
      ) : (
        <p className="py-6 text-center text-sm text-muted-foreground">لا عقد لهذا الشريك بعد</p>
      )}

      <FormDialog
        open={mode !== null}
        title={mode === "renew" ? "تجديد العقد سنة" : contract ? "تعديل العقد" : "إنشاء عقد"}
        description={
          mode === "renew"
            ? "مُدّ تاريخ الانتهاء سنة — راجعه ثم أكّد. النسب والشروط تبقى كما هي."
            : "الحد الأدنى للسعر يمنع أي خصم من النزول تحته. النسب تُضبط من تبويب «النسب»."
        }
        submitLabel={mode === "renew" ? "تأكيد التجديد" : "حفظ"}
        onClose={() => setMode(null)}
        onSubmit={() => void save()}
        isPending={isPending}
        submitDisabled={invalid}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="تاريخ البداية" htmlFor="ct-start">
            <input id="ct-start" type="date" className={fieldClass} value={form.start} onChange={(e) => setForm((f) => ({ ...f, start: e.target.value }))} />
          </Field>
          <Field
            label="تاريخ الانتهاء"
            htmlFor="ct-end"
            hint={form.start && form.end && form.end <= form.start ? "يجب أن يكون بعد البداية" : "حتى نهاية ذلك اليوم"}
          >
            <input id="ct-end" type="date" min={form.start} className={fieldClass} value={form.end} onChange={(e) => setForm((f) => ({ ...f, end: e.target.value }))} />
          </Field>
          <Field label="ساعات العمل من" htmlFor="ct-from">
            <input id="ct-from" type="time" dir="ltr" className={fieldClass} value={form.hoursFrom} onChange={(e) => setForm((f) => ({ ...f, hoursFrom: e.target.value }))} />
          </Field>
          <Field label="إلى" htmlFor="ct-to" hint={halfHours ? "حدّد البداية والنهاية معاً، أو اتركهما" : undefined}>
            <input id="ct-to" type="time" dir="ltr" className={fieldClass} value={form.hoursTo} onChange={(e) => setForm((f) => ({ ...f, hoursTo: e.target.value }))} />
          </Field>
        </div>

        <Chips
          legend="الخدمات المشمولة"
          options={SERVICE_TYPE_KEYS.map((k) => ({ value: k, label: SERVICE_TYPE_LABELS[k] }))}
          chosen={form.services}
          onToggle={(v) => toggle("services", v)}
        />

        {priced.length > 0 ? (
          <fieldset>
            <legend className="mb-1.5 text-[13px] font-semibold text-foreground">الحد الأدنى للسعر (د.ع)</legend>
            <p className="mb-2 text-xs text-muted-foreground">اختياري لكل خدمة — اتركه فارغاً لعدم وجود حد</p>
            <div className="grid grid-cols-2 gap-3">
              {priced.map((s) => (
                <label key={s} className="text-xs text-muted-foreground">
                  {labelOf(SERVICE_TYPE_LABELS, s)}
                  <input
                    type="number"
                    min={1}
                    step="any"
                    dir="ltr"
                    className={`${fieldClass} mt-1`}
                    value={form.minPrices[s] ?? ""}
                    onChange={(e) => setForm((f) => ({ ...f, minPrices: { ...f.minPrices, [s]: e.target.value } }))}
                  />
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}

        <Chips
          legend="المحافظات"
          hint="لا تختر شيئاً لشمول كل المحافظات"
          options={allGovernorates.map((g) => ({ value: g, label: g }))}
          chosen={form.governorates}
          onToggle={(v) => toggle("governorates", v)}
        />

        <Field label="شروط العقد" htmlFor="ct-terms">
          <textarea
            id="ct-terms"
            rows={5}
            maxLength={10000}
            className={`${fieldClass} h-auto py-2.5`}
            value={form.terms}
            onChange={(e) => setForm((f) => ({ ...f, terms: e.target.value }))}
          />
        </Field>

        <label className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
          <input
            type="checkbox"
            className="h-4 w-4 rounded border-input accent-[hsl(var(--primary))]"
            checked={form.isActive}
            onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
          />
          العقد فعّال — بإيقافه تتوقف تسوية طلبات الشريك
        </label>
      </FormDialog>
    </div>
  );
}

const primary =
  "inline-flex h-10 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90";
const secondary =
  "inline-flex h-10 items-center rounded-xl border border-border px-4 text-sm font-semibold text-foreground transition-colors hover:bg-accent";

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="mb-1 text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="min-h-10 rounded-lg border border-input bg-background px-3 py-2 text-sm leading-relaxed text-foreground">
        {children}
      </dd>
    </div>
  );
}

function Chips({
  legend,
  hint,
  options,
  chosen,
  onToggle,
}: {
  legend: string;
  hint?: string;
  options: { value: string; label: string }[];
  chosen: string[];
  onToggle: (value: string) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-[13px] font-semibold text-foreground">{legend}</legend>
      {hint ? <p className="mb-2 text-xs text-muted-foreground">{hint}</p> : null}
      <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded-xl border border-input p-2">
        {options.map((o) => {
          const on = chosen.includes(o.value);
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              onClick={() => onToggle(o.value)}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-accent"
              }`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
