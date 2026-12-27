import { z } from "zod";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { CALL_STAGE_KEYS, CallError, moveCall } from "@/server/services/online-calls";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({ status: z.enum(CALL_STAGE_KEYS, { message: "حالة الجلسة غير صالحة" }) }).strict();

const CODE = {
  404: ErrorCode.NOT_FOUND,
  409: ErrorCode.INVALID_STATE_TRANSITION,
  422: ErrorCode.BUSINESS_RULE_VIOLATION,
} as const;

// PATCH /api/sanad-sessions/[id] — one stage forward (req L445-453). The id is
// the online appointment's.
export const PATCH = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const { status } = await parseBody(req, schema);
  try {
    return ok(await moveCall(identity, id, status), { requestId });
  } catch (error) {
    if (error instanceof CallError) return fail(CODE[error.status], error.status, error.message, { requestId });
    throw error;
  }
});

export { schema };
