import { z } from "zod";
import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { cancelDocument } from "@/server/services/prescription-flow";
import { flowResponse } from "../../_lib/flow-response";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/prescriptions/[id]/cancel — #25: the doctor may cancel, and only
// while the recipient has not pressed «استلمت».
export const POST = withAuth<Ctx>({ roles: ["SUPER_ADMIN", "OPERATIONS", "DOCTOR"] }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  await parseBody(req, z.object({}).strict());
  return flowResponse(requestId, async () => {
    await cancelDocument(identity, id);
    return ok({ cancelled: true }, { requestId });
  });
});
