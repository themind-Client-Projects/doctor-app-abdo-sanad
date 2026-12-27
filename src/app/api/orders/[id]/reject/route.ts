import { z } from "zod";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { rejectOrder } from "@/server/services/order-dispatch";
import { decisionFields } from "../../decision";
import { orderFailure } from "../../order-failure";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.object(decisionFields).strict();

// POST /api/orders/[id]/reject — «رفض», before anyone is sent. Refunds, frees the coupon, the visit and the membership use.
export const POST = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, schema);
  try {
    const result = await rejectOrder({
      orderId: id,
      actorId: identity.userId,
      reason: input.reason || null,
      note: input.note || null,
    });
    return ok(result, { requestId });
  } catch (error) {
    return orderFailure(error, requestId);
  }
});

export { schema };
