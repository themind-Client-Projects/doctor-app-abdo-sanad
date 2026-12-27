import { z } from "zod";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { acceptOrder } from "@/server/services/order-dispatch";
import { orderFailure } from "../../order-failure";

type Ctx = { params: Promise<{ id: string }> };

// Accepting takes no input: `.strict()` on an empty object means a body that
// still carries an `employeeId` is a 400 instead of being quietly ignored.
const acceptOrderSchema = z.object({}).strict();

// POST /api/orders/[id]/accept — «قبول». Sends the order on when the patient
// already chose its provider.
export const POST = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  await parseBody(req, acceptOrderSchema);
  try {
    return ok(await acceptOrder({ orderId: id, actorId: identity.userId }), { requestId });
  } catch (error) {
    return orderFailure(error, requestId);
  }
});

export { acceptOrderSchema };
