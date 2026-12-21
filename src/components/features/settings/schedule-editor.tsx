"use client";

import { useEffect, useMemo, useState } from "react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { fieldClass } from "@/components/data/form-dialog";
import { invalidate } from "@/lib/request-cache";
import { DAY_LABELS, WEEK_ORDER, holdsASlot, type DayHours } from "@/lib/doctor-hours";

/**
 * أوقات الدوام — the hours every bookable appointment is cut from. Nothing in
 * any dashboard could set them, so a newly added doctor was listed with
 * «احجز موعد» and never had a single slot to offer.
 *
 * One editor for the administrator (`/api/partners/[id]/schedule`) and for the
 * doctor (`/api/dashboard/schedule`): both take the whole week and replace it.
 */

type Day = { on: boolean; startTime: string; endTime: string };

/** Only a starting point for a day being switched on; nothing is saved unasked. */
const NEW_DAY: Day = { on: false, startTime: "09:00", endTime: "17:00" };

/** The half-hours appointments are cut on: 00:00 … 23:30. */
const TIMES = Array.from(
  { length: 48 },
  (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`
);

const weekOf = (rows: DayHours[]): Day[] =>
  DAY_LABELS.map((_, d) => {
    const row = rows.find((r) => r.dayOfWeek === d);
    return row ? { on: true, startTime: row.startTime, endTime: row.endTime } : NEW_DAY;
  });

const isValid = (d: Day) => !d.on || holdsASlot(d);

export function ScheduleEditor({ url, emptyWarning }: { url: string; emptyWarning: string }) {
  const { data, isLoading, error, refetch } = useDashboardData<DayHours[]>({ url });
  const saved = useMemo(() => weekOf(data ?? []), [data]);
  const [week, setWeek] = useState<Day[]>(saved);
  useEffect(() => setWeek(saved), [saved]);

  const set = (day: number, patch: Partial<Day>) =>
    setWeek((w) => w.map((d, i) => (i === day ? { ...d, ...patch } : d)));

  const { mutate: save, isPending } = useMutation(
    async () =>
      apiFetch(url, {
        method: "PUT",
        body: JSON.stringify({
          schedules: week.flatMap((d, dayOfWeek) =>
            d.on ? [{ dayOfWeek, startTime: d.startTime, endTime: d.endTime }] : []
          ),
        }),
      }),
    {
      successMessage: "حُفظت أوقات الدوام",
      onSuccess: () => {
        invalidate("/api/public/doctors");
        void refetch();
      },
    }
  );

  if (error && !data) {
    return (
      <p className="text-sm text-destructive">
        تعذّر تحميل أوقات الدوام —{" "}
        <button type="button" className="underline" onClick={() => void refetch()}>
          إعادة المحاولة
        </button>
      </p>
    );
  }
  if (isLoading) return <p className="text-sm text-muted-foreground">جارِ التحميل...</p>;

  const valid = week.every(isValid);
  const changed = JSON.stringify(week) !== JSON.stringify(saved);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) void save();
      }}
    >
      {/* What is SAVED, not what is on screen: switching a day on fixes
          nothing for the patient until it is saved. */}
      {(data ?? []).length === 0 ? (
        <p
          role="alert"
          className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
        >
          {emptyWarning}
        </p>
      ) : null}

      <ul className="divide-y divide-border rounded-xl border border-border">
        {WEEK_ORDER.map((day) => {
          const d = week[day];
          return (
            <li key={day} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <label className="flex w-28 cursor-pointer items-center gap-2.5 text-sm font-medium text-foreground">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-input accent-[hsl(var(--primary))]"
                  checked={d.on}
                  onChange={(e) => set(day, { on: e.target.checked })}
                />
                {DAY_LABELS[day]}
              </label>
              {d.on ? (
                <div className="flex flex-1 flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  <span>من</span>
                  <TimeSelect
                    label={`بداية دوام ${DAY_LABELS[day]}`}
                    value={d.startTime}
                    options={TIMES.slice(0, -1)}
                    onChange={(startTime) => set(day, { startTime })}
                  />
                  <span>إلى</span>
                  <TimeSelect
                    label={`نهاية دوام ${DAY_LABELS[day]}`}
                    value={d.endTime}
                    options={TIMES.slice(1)}
                    onChange={(endTime) => set(day, { endTime })}
                  />
                  {isValid(d) ? null : (
                    <span className="text-xs font-semibold text-destructive">النهاية يجب أن تكون بعد البداية</span>
                  )}
                </div>
              ) : (
                <span className="text-sm text-muted-foreground">لا دوام</span>
              )}
            </li>
          );
        })}
      </ul>

      <button
        type="submit"
        disabled={!valid || !changed || isPending}
        className="h-10 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
      >
        {isPending ? "جارِ الحفظ..." : "حفظ أوقات الدوام"}
      </button>
    </form>
  );
}

function TimeSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  // Hours saved off the half-hour grid stay visible instead of silently
  // showing as some other time.
  const all = options.includes(value) ? options : [value, ...options];
  return (
    <select
      aria-label={label}
      dir="ltr"
      className={`${fieldClass} !w-28`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {all.map((t) => (
        <option key={t} value={t}>
          {t}
        </option>
      ))}
    </select>
  );
}
