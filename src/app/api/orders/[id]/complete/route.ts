import { z } from "zod";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { cashHolderUnclear, completeOrder, resultMissing } from "@/server/services/orders";
import { orderFailure } from "../../order-failure";

type Ctx = { params: Promise<{ id: string }> };

const schema = z
  .object({
    /** #38 — an unpaid order was paid in cash to the provider. */
    cashReceived: z.boolean().optional(),
    /** Which provider took it, when the order has more than one. */
    cashHolderId: z.string().trim().min(1).optional(),
    /** A lab or radiology order finished with nothing for the patient to open. */
    confirmNoResult: z.boolean().optional(),
  })
  .strict();

// POST /api/orders/[id]/complete — finish the order and distribute the revenue.
//
// This is the ONLY path to COMPLETED for the call centre.
export const POST = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, schema);

  try {
    if (!input.confirmNoResult && (await resultMissing(id))) {
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "لا نتيجة مرفوعة على هذا الطلب — أكّد إكماله دون نتيجة", {
        requestId,
      });
    }
    if (input.cashReceived && !input.cashHolderId && (await cashHolderUnclear(id))) {
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "على الطلب أكثر من منفّذ — حدّد من استلم المبلغ من المريض", {
        requestId,
      });
    }
    const result = await completeOrder({
      orderId: id,
      actorId: identity.userId,
      cashReceived: input.cashReceived === true,
      cashHolderId: input.cashHolderId ?? null,
    });

    // Settlement is reported, never silently swallowed: the service really was
    // delivered, so the order stays completed even if (say) the partner's
    // contract has expired — but an operator must be able to see that the money
    // did not move. Whether, not how much: who got what is the owner's.
    // Nothing failed and nothing was split is a free order: nothing is owed.
    return ok(
      { id, status: result.order.status, settled: result.settlementError === null, settlementError: result.settlementError },
      { requestId }
    );
  } catch (error) {
    return orderFailure(error, requestId);
  }
});

export { schema };
