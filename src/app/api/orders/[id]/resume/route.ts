import { z } from "zod";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { resumeOrder } from "@/server/services/order-dispatch";
import { orderFailure } from "../../order-failure";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({}).strict();

// POST /api/orders/[id]/resume — «استئناف»: back to where the hold found it.
export const POST = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  await parseBody(req, schema);
  try {
    return ok(await resumeOrder({ orderId: id, actorId: identity.userId }), { requestId });
  } catch (error) {
    return orderFailure(error, requestId);
  }
});

export { schema };
