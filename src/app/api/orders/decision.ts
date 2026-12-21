import { z } from "zod";

/**
 * The two texts of a refusal, a hold or a cancellation, kept apart because they
 * have different readers: `reason` is printed in the patient's notice word for
 * word, `note` stays in the activity log. There was only the first, and the
 * form said it was «for the log».
 */
export const decisionFields = {
  reason: z.string().trim().max(500).optional(),
  note: z.string().trim().max(500).optional(),
};
