import { z } from "zod";
import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { jsonValue, parseBody } from "@/lib/validation";
import { updateSample } from "@/server/services/clinical-results";
import { clinicalResponse } from "../_lib/clinical-response";

type Ctx = { params: Promise<{ id: string }> };

const updateLabSampleSchema = z
  .object({
    status: z
      .enum(["received", "in_lab", "testing", "ready", "sent_to_doctor", "sent_to_patient"], { message: "حالة غير صالحة" })
      .optional(),
    results: z.record(z.string(), jsonValue).optional(),
  })
  .strict()
  .refine((v) => v.status !== undefined || v.results !== undefined, { message: "لا تغيير لحفظه" });

// PATCH /api/lab-samples/[id] — one rung forward, or the lab's figures. The
// rules, and who is told, are in `clinical-results.ts`.
export const PATCH = withAuth<Ctx>({ roles: ["SUPER_ADMIN", "OPERATIONS", "LAB"] }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, updateLabSampleSchema);
  return clinicalResponse(requestId, async () => ok(await updateSample(identity, id, input), { requestId }));
});

export { updateLabSampleSchema };
