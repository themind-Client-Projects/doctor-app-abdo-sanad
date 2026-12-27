import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";

const schema = z.object({ available: z.boolean() }).strict();

// PATCH /api/v1/me/blood-bank/donor — «المتبرع يملك زر (متاح / غير متاح) في
// حسابه» (owner's answer #53). Off takes them off the public list at once;
// their approval is kept, so switching back on needs no second review.
export const PATCH = withAuth({}, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { available } = await parseBody(req, schema);
  const n = await prisma.bloodBankRequest.updateMany({
    where: { userId: identity.userId, requestType: "DONOR", status: { not: "cancelled" } },
    data: { available },
  });
  if (n.count === 0) return fail(ErrorCode.NOT_FOUND, 404, "لست مسجّلاً متبرعاً", { requestId });
  return ok({ available }, { requestId });
});

export { schema as donorAvailabilitySchema };
