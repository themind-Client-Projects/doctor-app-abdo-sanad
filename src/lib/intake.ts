import { z } from "zod";
import { phoneField } from "@/lib/validation";

/**
 * What a patient tells the app that has no column of its own — kept whole on
 * `Order.intake` for the call centre and whoever does the job.
 *
 * One schema for both doors an order comes in by: a request to the call centre
 * and a booking with a provider.
 */
export const intakeSchema = z
  .object({
    healthStatus: z.string().trim().max(1000).optional(),
    careNeeds: z.string().trim().max(1000).optional(),
    specialty: z.string().trim().max(120).optional(),
    doctorName: z.string().trim().max(160).optional(),
    preferredDate: z.string().trim().max(40).optional(),
    /** The service picked on the form, in the patient's words. */
    service: z.string().trim().max(120).optional(),
    /** Who to call — #47's form is often filled for a parent or a child. */
    contactName: z.string().trim().max(120).optional(),
    contactPhone: z.preprocess((v) => (v === "" ? undefined : v), phoneField.optional()),
    additionalServices: z.array(z.string().trim().max(60)).max(10).optional(),
    /** A taxi: the car asked for, who rides, and how often. None of the three
     *  moves the price — the owner has not ruled on a weekly or monthly fare. */
    vehicleType: z.string().trim().max(60).optional(),
    passengerCount: z.number().int().min(1).max(20).optional(),
    tripPlan: z.string().trim().max(60).optional(),
    notes: z.string().trim().max(1000).optional(),
  })
  .strict();

export type Intake = z.infer<typeof intakeSchema>;
