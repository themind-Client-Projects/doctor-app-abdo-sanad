import { z } from "zod";

/** A doctor's half-hour, as the booking drawer sends one. */
export const slotSchema = z
  .object({
    date: z.string().pipe(z.coerce.date({ message: "التاريخ غير صالح" })),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: "الوقت غير صالح" }),
  })
  .strict();
