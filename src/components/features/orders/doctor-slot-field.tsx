"use client";

import { useMemo } from "react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { Field, fieldClass } from "@/components/data/form-dialog";
import { freeSlots, type TakenSlot, type WorkingHours } from "@/lib/doctor-slots";
import { formatDate } from "@/lib/format";
import { baghdadDayKey } from "@/lib/time";

export type SlotValue = { day: string; time: string } | null;

/** As `slotSchema` reads it: noon in Baghdad, so no timezone moves the day. */
export const slotBody = (v: NonNullable<SlotValue>) => ({ date: `${v.day}T12:00:00+03:00`, time: v.time });

const DAYS_AHEAD = 30;

/**
 * A doctor's free half-hours, by the rule the booking drawer offers a patient
 * and the server holds both to.
 */
export function DoctorSlotField({
  doctorId,
  channel,
  service,
  value,
  onChange,
}: {
  /** `DoctorProfile.id`. */
  doctorId: string;
  channel: string;
  service: string;
  value: SlotValue;
  onChange: (value: SlotValue) => void;
}) {
  const { data, isLoading, error } = useDashboardData<{ schedules: WorkingHours[]; booked?: TakenSlot[] }>({
    url: `/api/public/doctors/${doctorId}`,
    params: { channel, service },
  });

  const days = useMemo(() => {
    if (!data) return [];
    return Array.from({ length: DAYS_AHEAD }, (_, i) => baghdadDayKey(new Date(Date.now() + i * 86_400_000)))
      .map((day) => ({ day, times: freeSlots(data.schedules, data.booked ?? [], day) }))
      .filter((d) => d.times.length > 0);
  }, [data]);

  if (isLoading) return <p className="text-xs text-muted-foreground">جارِ تحميل مواعيد الطبيب...</p>;
  if (error) return <p className="text-xs text-destructive">تعذّر تحميل مواعيد الطبيب — {error}</p>;
  if (days.length === 0) {
    return <p className="text-xs text-muted-foreground">لا وقت شاغراً لدى الطبيب خلال {DAYS_AHEAD} يوماً — اختر طبيباً آخر.</p>;
  }
  const times = days.find((d) => d.day === value?.day)?.times ?? [];

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="اليوم" htmlFor="slot-day">
        <select
          id="slot-day"
          className={fieldClass}
          value={value?.day ?? ""}
          onChange={(e) => {
            const day = days.find((d) => d.day === e.target.value);
            onChange(day ? { day: day.day, time: day.times[0] } : null);
          }}
        >
          <option value="">— اختر —</option>
          {days.map((d) => (
            <option key={d.day} value={d.day}>
              {formatDate(`${d.day}T12:00:00+03:00`)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="الوقت" htmlFor="slot-time">
        <select
          id="slot-time"
          className={fieldClass}
          value={value?.time ?? ""}
          disabled={!value}
          onChange={(e) => value && onChange({ day: value.day, time: e.target.value })}
        >
          {value ? null : <option value="">—</option>}
          {times.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}
