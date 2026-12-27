import { z } from "zod";
import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody, safeUrl } from "@/lib/validation";
import { updateStudy } from "@/server/services/clinical-results";
import { clinicalResponse } from "../../lab-samples/_lib/clinical-response";

type Ctx = { params: Promise<{ id: string }> };

const updateRadiologyRequestSchema = z
  .object({
    status: z
      .enum(["scheduled", "imaged", "report_ready", "images_attached", "sent_to_doctor"], { message: "حالة غير صالحة" })
      .optional(),
    report: z.string().trim().max(10_000).optional(),
    /** Opened by a doctor or an employee as links — never `javascript:`. */
    images: z.array(safeUrl, { message: "الصور غير صالحة" }).max(50).optional(),
    equipmentType: z.string().trim().max(160).optional(),
    appointmentDate: z
      .union([z.string(), z.number()], { message: "تاريخ الموعد غير صالح" })
      .pipe(z.coerce.date({ message: "تاريخ الموعد غير صالح" }))
      .optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: "لا تغيير لحفظه" });

// PATCH /api/radiology-requests/[id] — one rung forward, or the centre's
// report and images. The rules are in `clinical-results.ts`.
export const PATCH = withAuth<Ctx>({ roles: ["SUPER_ADMIN", "OPERATIONS", "RADIOLOGY"] }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, updateRadiologyRequestSchema);
  return clinicalResponse(requestId, async () => ok(await updateStudy(identity, id, input), { requestId }));
});

export { updateRadiologyRequestSchema };
