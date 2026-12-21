import { z } from "zod";
import { serviceTypeSchema } from "@/lib/validation";

/** A blank field reached here as 0 and made the service free. */
const price = z
  .number({ message: "السعر غير صالح" })
  .finite()
  .positive({ message: "السعر يجب أن يكون أكبر من صفر" })
  .max(1_000_000_000, { message: "السعر غير صالح" });

export const pricingSchema = z
  .object({
    serviceType: serviceTypeSchema,
    basePrice: price,
    sanadPrice: price.nullable().optional(),
    complexPrice: price.nullable().optional(),
    discountPercent: z
      .number({ message: "الخصم غير صالح" })
      .finite()
      .min(0, { message: "الخصم بين 0 و100" })
      .max(100, { message: "الخصم بين 0 و100" })
      .nullable()
      .optional(),
    isActive: z.boolean().default(true),
  })
  .strict();
