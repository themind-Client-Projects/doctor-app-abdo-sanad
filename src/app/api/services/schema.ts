import { z } from "zod";

export const serviceStatus = z.enum(["ACTIVE", "SUSPENDED", "PAUSED", "REACTIVATED"], { message: "حالة غير صالحة" });

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: "حدّد وقت البداية ووقت النهاية معاً" });

/** Both ends or neither: half a range was dropped with «تم التحديث». */
export const workHoursSchema = z.object({ from: clock, to: clock }).strict();
