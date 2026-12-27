import { z } from "zod";
import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { patientChoosesPharmacy } from "@/server/services/prescription-flow";
import { flowResponse } from "@/app/api/prescriptions/_lib/flow-response";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.union([
  z.object({ pharmacyId: z.string().trim().min(1) }).strict(),
  z.object({ delivery: z.literal(true) }).strict(),
]);

// POST /api/v1/me/prescriptions/[id]/pharmacy — #24, the patient's half:
// «ليختار الصيدلية أو يطلب توصيلها عبر التطبيق». `{ pharmacyId }` sends it to
// that pharmacy's incoming table; `{ delivery: true }` hands it to the call
// centre to route. No payment is taken here — that is parked (#43/#46).
export const POST = withAuth<Ctx>({}, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, schema);
  return flowResponse(requestId, async () => {
    await patientChoosesPharmacy(identity.userId, id, input);
    return ok({ done: true }, { requestId });
  });
});

export { schema as choosePharmacySchema };
