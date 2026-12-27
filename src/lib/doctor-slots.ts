import { baghdadDayKey, startOfBaghdadDay } from "@/lib/time";

/**
 * A doctor's bookable half-hours — the ONE definition of them.
 *
 * The booking drawer had it right; the reschedule drawer had its own copy that
 * offered taken slots and hours already gone; the server checked neither, so a
 * booking for last Tuesday at 03:00 was accepted. All three use this now.
 *
 * Times are the clinic's wall clock, which is Baghdad's.
 */

export const SLOT_MINUTES = 30;

export type WorkingHours = { dayOfWeek: number; startTime: string; endTime: string };
/** A slot someone holds: Baghdad day + time. */
export type TakenSlot = { day: string; time: string };

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes since midnight, or null for anything that is not HH:MM. */
export function minutesOf(time: string): number | null {
  const m = HHMM.exec(time);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

const hhmm = (mins: number) =>
  `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;

/** The weekday (0 = Sunday) of a "YYYY-MM-DD", whatever timezone runs this. */
export function weekdayOfKey(dayKey: string): number {
  return new Date(`${dayKey}T00:00:00Z`).getUTCDay();
}

/** The instant a visit starts: midnight in Baghdad on its day, plus its time. */
export function slotInstant(date: Date, time: string): Date | null {
  const mins = minutesOf(time);
  return mins === null ? null : new Date(startOfBaghdadDay(date).getTime() + mins * 60_000);
}

/** The row for a day, or null if the doctor does not work then. */
export function hoursOn<T extends WorkingHours>(schedules: readonly T[], dayKey: string): T | null {
  const weekday = weekdayOfKey(dayKey);
  return schedules.find((r) => r.dayOfWeek === weekday) ?? null;
}

/** How far ahead a patient picks a day. */
export const BOOKING_DAYS = 14;

/**
 * The days a patient can still book, each with its free half-hours.
 *
 * For a client that cannot import `freeSlots`: the phone app would otherwise
 * write the rule a second time, in another language, and drift from it.
 */
export function freeDays(
  schedules: readonly WorkingHours[],
  booked: readonly TakenSlot[],
  now: Date = new Date()
): { date: string; times: string[] }[] {
  const today = startOfBaghdadDay(now).getTime();
  return Array.from({ length: BOOKING_DAYS }, (_, i) => baghdadDayKey(new Date(today + i * 86_400_000)))
    .map((date) => ({ date, times: freeSlots(schedules, booked, date, now) }))
    .filter((day) => day.times.length > 0);
}

/** The half-hours of a day still free: working hours, less taken, less passed. */
export function freeSlots(
  schedules: readonly WorkingHours[],
  booked: readonly TakenSlot[],
  dayKey: string,
  now: Date = new Date()
): string[] {
  const row = hoursOn(schedules, dayKey);
  if (!row) return [];
  const start = minutesOf(row.startTime);
  const end = minutesOf(row.endTime);
  if (start === null || end === null) return [];

  const today = baghdadDayKey(now);
  if (dayKey < today) return [];
  const passed =
    dayKey === today ? (now.getTime() - startOfBaghdadDay(now).getTime()) / 60_000 : -1;
  // By overlap, not equality: a booking made by staff at 10:15 holds both
  // 10:00 and 10:30.
  const held = booked
    .filter((b) => b.day === dayKey)
    .map((b) => minutesOf(b.time))
    .filter((m): m is number => m !== null);

  const out: string[] = [];
  for (let m = start; m + SLOT_MINUTES <= end; m += SLOT_MINUTES) {
    if (m <= passed) continue;
    if (held.some((h) => Math.abs(h - m) < SLOT_MINUTES)) continue;
    out.push(hhmm(m));
  }
  return out;
}
