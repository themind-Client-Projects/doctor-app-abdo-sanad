import { z } from "zod";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, okList } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import { ARCHIVE_LIMIT, CURRENT_LIMIT, IncomingError, SECTION_ROLES, listIncoming } from "@/server/services/incoming-work";

const querySchema = z
  .object({ tab: z.enum(["current", "archive"]).default("current") })
  .strict();

// GET /api/incoming?tab=current|archive — جدول العمل الوارد (owner's answers #9–#16).
//
// The section's own incoming work: orders assigned to it, prescriptions sent
// to it, referrals addressed to it — one row each, one ladder for all three.
// SUPER_ADMIN sees every section's, because after five minutes only the admin
// may undo a step (#11) and needs somewhere to find the row.
export const GET = withAuth({ roles: ["SUPER_ADMIN", ...SECTION_ROLES] }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { tab } = parseQuery(req.nextUrl.searchParams, querySchema);
  try {
    const rows = await listIncoming(identity, tab);
    const limit = tab === "current" ? CURRENT_LIMIT : ARCHIVE_LIMIT;
    // `hasMore` lets the screen say its search covers only what is loaded.
    return okList(rows, { nextCursor: null, hasMore: rows.length >= limit, limit }, { requestId });
  } catch (error) {
    if (error instanceof IncomingError) {
      return fail(ErrorCode.FORBIDDEN, error.status, error.message, { requestId });
    }
    throw error;
  }
});

export { querySchema };
