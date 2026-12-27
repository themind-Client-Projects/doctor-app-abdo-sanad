import { z } from "zod";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import { FIELD_ROLES, FieldWorkError, listFieldWork } from "@/server/services/field-work";

const querySchema = z.object({ tab: z.enum(["incoming", "current", "done"]).default("current") }).strict();

// GET /api/field-work?tab=incoming|current|done — the nurse's and driver's
// work (owner's answers #33, #36): offered orders waiting on «موافق», accepted
// ones on the ladder, and finished ones kept out of the running list.
export const GET = withAuth({ roles: FIELD_ROLES }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { tab } = parseQuery(req.nextUrl.searchParams, querySchema);
  try {
    return ok(await listFieldWork(identity, tab), { requestId });
  } catch (error) {
    if (error instanceof FieldWorkError) return fail(ErrorCode.FORBIDDEN, error.status, error.message, { requestId });
    throw error;
  }
});

export { querySchema };
