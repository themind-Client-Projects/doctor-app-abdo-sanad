import { z } from "zod";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { FIELD_STEPS } from "@/server/services/orders";
import {
  FIELD_DECLINE_REASONS,
  FIELD_ROLES,
  FieldWorkError,
  acceptFieldOrder,
  advanceFieldOrder,
  completeByProvider,
  declineFieldOrder,
  type FieldDeclineReason,
} from "@/server/services/field-work";

type Ctx = { params: Promise<{ id: string }> };

const reasons = Object.keys(FIELD_DECLINE_REASONS) as [FieldDeclineReason, ...FieldDeclineReason[]];

// One action per press. `.strict()` everywhere: the time of every step, who
// collected the cash and the amount owed are the server's, never the body's.
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept") }).strict(),
  z.object({ action: z.literal("decline"), reason: z.enum(reasons, { message: "اختر سبب الرفض" }) }).strict(),
  z.object({ action: z.literal("advance"), step: z.enum(FIELD_STEPS) }).strict(),
  z
    .object({
      action: z.literal("complete"),
      /** «تم استلام المبلغ النقدي من المريض» — #38. */
      cashReceived: z.boolean().optional(),
      note: z.string().trim().max(500).optional(),
    })
    .strict(),
]);

const CODE = {
  400: ErrorCode.VALIDATION_FAILED,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  409: ErrorCode.INVALID_STATE_TRANSITION,
  422: ErrorCode.BUSINESS_RULE_VIOLATION,
} as const;

// POST /api/field-work/[id] — «موافق» · «غير موافق» · في الطريق / وصلت /
// قيد التنفيذ · «مكتمل» with the cash confirmation (#33–#38).
export const POST = withAuth<Ctx>({ roles: FIELD_ROLES }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, schema);
  try {
    switch (input.action) {
      case "accept":
        await acceptFieldOrder(identity, id);
        return ok({ done: true }, { requestId });
      case "decline":
        await declineFieldOrder(identity, id, input.reason);
        return ok({ done: true }, { requestId });
      case "advance":
        await advanceFieldOrder(identity, id, input.step);
        return ok({ done: true }, { requestId });
      case "complete":
        return ok(await completeByProvider(identity, id, input), { requestId });
    }
  } catch (error) {
    if (error instanceof FieldWorkError) return fail(CODE[error.status], error.status, error.message, { requestId });
    throw error;
  }
});

export { schema };
