import { DAY_LABELS, WEEK_ORDER, type DayHours } from '@/lib/doctor-hours';

/**
 * أوقات الدوام — the hours the booking drawer cuts its slots from, so what the
 * patient reads here is what they can book. A doctor with none says so.
 */
export function WeeklyHours({ schedules }: { schedules: DayHours[] }) {
  const days = WEEK_ORDER.flatMap((d) => schedules.filter((s) => s.dayOfWeek === d));
  if (days.length === 0) {
    return <p className="text-sm text-gray-500">لم تُحدَّد أوقات الدوام بعد</p>;
  }
  return (
    <ul className="space-y-1.5">
      {days.map((s) => (
        <li key={s.dayOfWeek} className="flex items-center justify-between text-sm">
          <span className="font-medium text-gray-600">{DAY_LABELS[s.dayOfWeek]}</span>
          <span className="font-bold text-gray-900">
            {s.startTime} — {s.endTime}
          </span>
        </li>
      ))}
    </ul>
  );
}
