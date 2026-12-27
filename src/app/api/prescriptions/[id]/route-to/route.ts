import { z } from "zod";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { routeByCallCentre } from "@/server/services/prescription-flow";
import { flowResponse } from "../../_lib/flow-response";

type Ctx = { params: Promise<{ id: string }> };

const schema = z
  .object({
    recipientId: z.string().trim().min(1).optional(),
    handled: z.literal(true).optional(),
    /** #31 — turn a doctor's field-service request into an order. */
    createOrder: z.literal(true).optional(),
    /** Take back «تمت المعالجة» or a routing nobody has received yet. */
    reopen: z.literal(true).optional(),
  })
  .strict()
  .refine((v) => [v.recipientId, v.handled, v.createOrder, v.reopen].filter(Boolean).length === 1, {
    message: "اختر الجهة، أو حوّله إلى طلب خدمة، أو علّمه كمُعالَج — واحداً فقط",
  });

// POST /api/prescriptions/[id]/route-to — the call centre acting on a
// «توجيه عام عبر التطبيق» document (#23) or a patient's delivery request (#24).
export const POST = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, schema);
  return flowResponse(requestId, async () => {
    const result = await routeByCallCentre(identity, id, input);
    return ok({ routed: true, ...result }, { requestId });
  });
});

export { schema };
