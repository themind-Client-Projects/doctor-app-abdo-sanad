import { z } from "zod";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { reviewFile } from "@/server/services/stored-files";
import { storageResponse } from "../../../_lib/storage-response";

type Ctx = { params: Promise<{ id: string }> };

const schema = z
  .object({ approve: z.boolean(), note: z.string().trim().max(300).optional() })
  .strict();

// POST /api/files/[id]/review — approve or reject a provider's upload (#41, #54).
export const POST = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, schema);
  return storageResponse(requestId, async () => {
    const row = await reviewFile(identity, id, input.approve, input.note);
    return ok({ id: row.id, status: row.status }, { requestId });
  });
});

export { schema };
