import { z } from "zod";
import { SLOT_MINUTES, minutesOf } from "@/lib/doctor-slots";

/**
 * A doctor's weekly working hours — the rows every bookable slot is cut from.
 *
 * Free of prisma: the editor, the patient screens and the two routes that write
 * hours (the admin's and the doctor's own) all read the rules from here.
 */

export type DayHours = { dayOfWeek: number; startTime: string; endTime: string };

/** 0 = Sunday, as `Date.getDay()` and `DoctorSchedule.dayOfWeek` count. */
export const DAY_LABELS = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"] as const;

/** The week as it is written in Iraq: Saturday first, Friday last. */
export const WEEK_ORDER = [6, 0, 1, 2, 3, 4, 5] as const;

/** Can a day's hours hold at least one appointment? */
export function holdsASlot(d: Pick<DayHours, "startTime" | "endTime">): boolean {
  const from = minutesOf(d.startTime);
  const to = minutesOf(d.endTime);
  return from !== null && to !== null && to - from >= SLOT_MINUTES;
}

const time = z
  .string({ message: "وقت غير صالح" })
  .refine((t) => minutesOf(t) !== null, { message: "الوقت يُكتب بصيغة 09:30" });

const dayHoursSchema = z
  .object({
    dayOfWeek: z
      .number({ message: "يوم غير صالح" })
      .int({ message: "يوم غير صالح" })
      .min(0, { message: "يوم غير صالح" })
      .max(6, { message: "يوم غير صالح" }),
    startTime: time,
    endTime: time,
  })
  .strict()
  .refine(holdsASlot, {
    message: "نهاية الدوام بعد بدايته بنصف ساعة على الأقل",
    path: ["endTime"],
  });

/** The whole week, replacing what was there. Empty means "no hours". */
export const weeklyHoursSchema = z
  .object({
    schedules: z
      .array(dayHoursSchema, { message: "قائمة الدوام غير صالحة" })
      .max(7, { message: "سبعة أيام على الأكثر" })
      .refine((rows) => new Set(rows.map((r) => r.dayOfWeek)).size === rows.length, {
        message: "لكل يوم دوام واحد",
      }),
  })
  .strict();
