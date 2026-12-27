import { z } from "zod";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import { appointmentFee } from "@/server/services/appointment-quote";

const querySchema = z.object({
  doctorId: z.string().trim().min(1),
  type: z.enum(["IN_PERSON", "ONLINE", "HOME_VISIT", "SURGERY"]).default("IN_PERSON"),
  source: z.enum(["DIRECT", "SANAD", "COMPLEX"]).default("DIRECT"),
});

// GET /api/v1/me/quote — the fee this patient would pay for this appointment,
// computed exactly as the booking will compute it: the figure the drawer shows
// beside «أوافق على سعر الكشفية» (#43).
export const GET = withAuth({ roles: ["PATIENT"] }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const q = parseQuery(req.nextUrl.searchParams, querySchema);
  const fee = await appointmentFee({ doctorId: q.doctorId, type: q.type, source: q.source, patientId: identity.userId });
  if (!fee) return fail(ErrorCode.NOT_FOUND, 404, "الطبيب غير موجود", { requestId });
  return ok({ price: fee.price === null ? null : Number(fee.price) }, { requestId });
});

export { querySchema as quoteQuerySchema };
