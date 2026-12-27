import { z } from "zod";
import { ROLES, withAuth } from "@/lib/api-auth";
import { okList } from "@/lib/api-response";
import { parseQuery, serviceTypeSchema } from "@/lib/validation";
import { dispatchBoard } from "@/server/services/dispatch-board";

const querySchema = z.object({
  type: z.enum(["DOCTOR", "LAB", "PHARMACY", "NURSE", "DRIVER", "RADIOLOGY"], { message: "نوع الشريك غير صالح" }),
  /** The order being dispatched: marks and sorts by who fits it. */
  orderId: z.string().trim().min(1).optional(),
  /** Or the service of a phone order not written yet. */
  serviceType: serviceTypeSchema.optional(),
});

// GET /api/operations/providers?type=&orderId= — مركز توزيع المهام.
//
// Apart from `/api/partners`, which is the owner's list and carries contracts
// and accounts: dispatch needs neither.
export const GET = withAuth({ roles: ROLES.OPERATIONS }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { type, orderId, serviceType } = parseQuery(req.nextUrl.searchParams, querySchema);
  const rows = await dispatchBoard(type, { orderId, serviceType });
  return okList(rows, { nextCursor: null, hasMore: false, limit: rows.length }, { requestId });
});

export { querySchema };
