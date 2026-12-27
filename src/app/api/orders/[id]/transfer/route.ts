import { z } from "zod";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { transferOrder } from "@/server/services/order-dispatch";
import { orderFailure } from "../../order-failure";

type Ctx = { params: Promise<{ id: string }> };

// Only the target is accepted — the employee handing the order on is the
// verified caller. Naming oneself is «استلام»: taking over an absent colleague's.
const transferOrderSchema = z
  .object({
    targetEmployeeId: z
      .string({ message: "الموظف المستهدف مطلوب" })
      .trim()
      .min(1, { message: "الموظف المستهدف مطلوب" }),
  })
  .strict();

// POST /api/orders/[id]/transfer — «تحويل» (req L321) and «استلام».
export const POST = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const { targetEmployeeId } = await parseBody(req, transferOrderSchema);
  try {
    const result = await transferOrder({
      orderId: id,
      actorId: identity.userId,
      isAdmin: identity.role === "SUPER_ADMIN",
      targetId: targetEmployeeId,
    });
    return ok(result, { requestId });
  } catch (error) {
    return orderFailure(error, requestId);
  }
});

export { transferOrderSchema };
