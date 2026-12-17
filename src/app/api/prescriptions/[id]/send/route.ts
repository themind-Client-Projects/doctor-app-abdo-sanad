import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { documentInputSchema, updateDraft } from "@/server/services/prescription-flow";
import { flowResponse } from "../../_lib/flow-response";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/prescriptions/[id]/send — «إرسال الوصفة» on a saved draft (#18).
//
// Takes the form as it stands, so what is sent is exactly what the doctor sees
// — not whatever was last saved. The same path as PUT with `status: "new"`,
// named for the button.
export const POST = withAuth<Ctx>({ roles: ["SUPER_ADMIN", "OPERATIONS", "DOCTOR"] }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, documentInputSchema);
  return flowResponse(requestId, async () =>
    ok(await updateDraft(identity, id, { ...input, status: "new" }), { requestId })
  );
});
