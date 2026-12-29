"use client";

import { useCallback, useMemo, useState } from "react";
import { ToggleLeft } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill } from "@/components/data/crud-kit";
import { formatCurrency } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// خيارات النظام — "يكون معلق تفعيله من الادمن فقط"
//
// Not a DataTable: there are four switches, they are seeded rather than created,
// and the thing an admin needs here is to read what each one does before
// flipping it — which a dense table row cannot carry. Cards with the
// description visible.
// ─────────────────────────────────────────────────────────────

type Flag = {
  key: string;
  label: string;
  description: string | null;
  group: string;
  isEnabled: boolean;
  numericValue: number | null;
};

/** Switches that carry a price. Known here rather than read off «is there a
 *  price now»: an emptied one hid its own button, and could never be set again. */
const PRICED = new Set(["taxi.nursing_addon"]);

/** Where the stored description says more than the switch does. */
const NOTES: Record<string, string> = {
  "booking.electronic_deduction":
    "يخص المكالمات الأونلاين والتكسي، وحين يكفي رصيد المريض. زيارة العيادة تُدفع نقداً فيها.",
};

const GROUP_LABELS: Record<string, string> = {
  booking: "الحجز والدفع",
  taxi: "التاكسي",
  sanad: "سند",
  general: "عام",
};

export default function FeaturesPage() {
  const { data, isLoading, error, refetch } = useDashboardData<Flag[]>({
    url: "/api/feature-flags",
  });

  const [editing, setEditing] = useState<Flag | null>(null);
  const [value, setValue] = useState("");
  const [switching, setSwitching] = useState<Flag | null>(null);

  const close = useCallback(() => {
    setEditing(null);
    setValue("");
  }, []);

  const closeSwitch = useCallback(() => setSwitching(null), []);

  const { mutate: toggle, isPending: toggling } = useMutation(
    async (flag: Flag) =>
      apiFetch(`/api/feature-flags/${flag.key}`, {
        method: "PATCH",
        body: JSON.stringify({ isEnabled: !flag.isEnabled }),
      }),
    {
      successMessage: "تم تحديث الخيار",
      onSuccess: () => {
        closeSwitch();
        void refetch();
      },
    }
  );

  const { mutate: saveValue, isPending: saving } = useMutation(
    async () =>
      apiFetch(`/api/feature-flags/${editing!.key}`, {
        method: "PATCH",
        body: JSON.stringify({ numericValue: Number(value) }),
      }),
    {
      successMessage: "تم تحديث السعر",
      onSuccess: () => {
        close();
        void refetch();
      },
    }
  );

  const grouped = useMemo(() => {
    const out = new Map<string, Flag[]>();
    for (const f of data ?? []) {
      const list = out.get(f.group) ?? [];
      list.push(f);
      out.set(f.group, list);
    }
    return [...out.entries()];
  }, [data]);

  return (
    <div className="space-y-5">
      <PageHeader
        title="خيارات النظام"
        subtitle="تفعيل أو تعليق خيارات التطبيق — لا تظهر للمستخدم إلا بعد تفعيلها من هنا"
        icon={ToggleLeft}
      />

      {error ? (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-card p-10 text-center text-sm text-destructive">
          تعذّر تحميل الخيارات
          <button
            type="button"
            onClick={() => void refetch()}
            className="rounded-xl border border-border px-4 py-2 font-medium text-foreground hover:bg-accent"
          >
            إعادة المحاولة
          </button>
        </div>
      ) : isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-2xl border border-border bg-card" />
          ))}
        </div>
      ) : (
        grouped.map(([group, flags]) => (
          <section key={group} className="space-y-3">
            <h2 className="text-sm font-semibold text-muted-foreground">
              {GROUP_LABELS[group] ?? group}
            </h2>

            {flags.map((flag) => (
              <div
                key={flag.key}
                className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-border bg-card p-4"
              >
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                    {flag.label}
                    <Pill tone={flag.isEnabled ? "positive" : "neutral"}>
                      {flag.isEnabled ? "مفعّل" : "معلّق"}
                    </Pill>
                  </p>
                  {flag.description ? (
                    <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                      {flag.description}
                    </p>
                  ) : null}
                  {NOTES[flag.key] ? (
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{NOTES[flag.key]}</p>
                  ) : null}

                  {PRICED.has(flag.key) ? (
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(flag);
                        setValue(String(flag.numericValue ?? ""));
                      }}
                      className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-muted px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                    >
                      {flag.numericValue === null
                        ? "لا سعر محدّد — تُحسب مجاناً"
                        : `السعر المحدّد: ${formatCurrency(flag.numericValue)}`}
                      <span className="text-muted-foreground">— تعديل</span>
                    </button>
                  ) : null}
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={flag.isEnabled}
                  aria-label={`${flag.isEnabled ? "تعليق" : "تفعيل"} ${flag.label}`}
                  onClick={() => setSwitching(flag)}
                  className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                    flag.isEnabled ? "bg-emerald-500" : "bg-muted-foreground/30"
                  }`}
                >
                  {/* RTL: the knob travels from the start edge, so `end-*`
                      would move it the wrong way. */}
                  <span
                    className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-[inset-inline-start] ${
                      flag.isEnabled ? "start-6" : "start-1"
                    }`}
                  />
                </button>
              </div>
            ))}
          </section>
        ))
      )}

      <FormDialog
        open={editing !== null}
        title="تعديل السعر المحدّد"
        description={editing?.label}
        onClose={close}
        onSubmit={() => void saveValue()}
        isPending={saving}
        submitDisabled={value.trim() === "" || !(Number(value) >= 0)}
      >
        <Field
          label="السعر (د.ع)"
          htmlFor="flag-value"
          hint="يُطبَّق على كل طلب يستخدم هذا الخيار"
        >
          <input
            id="flag-value"
            type="number"
            min={0}
            dir="ltr"
            className={fieldClass}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </Field>
      </FormDialog>

      <FormDialog
        open={switching !== null}
        title={switching?.isEnabled ? "تعليق الخيار" : "تفعيل الخيار"}
        description={
          switching
            ? `«${switching.label}» — يسري على كل المرضى في التطبيق خلال دقائق.`
            : undefined
        }
        submitLabel={switching?.isEnabled ? "تعليق" : "تفعيل"}
        submitTone={switching?.isEnabled ? "danger" : "primary"}
        onClose={closeSwitch}
        onSubmit={() => void (switching && toggle(switching))}
        isPending={toggling}
      />
    </div>
  );
}
