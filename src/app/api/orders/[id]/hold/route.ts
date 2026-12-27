import { z } from "zod";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { holdOrder } from "@/server/services/order-dispatch";
import { decisionFields } from "../../decision";
import { orderFailure } from "../../order-failure";

type Ctx = { params: Promise<{ id: string }> };

const schema = z
  .object({
    ...decisionFields,
    // The patient is told their order stopped, so they are told why.
    reason: z
      .string({ message: "اكتب سبب التعليق" })
      .trim()
      .min(2, { message: "اكتب سبب التعليق" })
      .max(500),
  })
  .strict();

// POST /api/orders/[id]/hold — «تعليق». Undone by /resume, and only by it.
export const POST = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, schema);
  try {
    const result = await holdOrder({
      orderId: id,
      actorId: identity.userId,
      reason: input.reason,
      note: input.note || null,
    });
    return ok(result, { requestId });
  } catch (error) {
    return orderFailure(error, requestId);
  }
});

export { schema };
