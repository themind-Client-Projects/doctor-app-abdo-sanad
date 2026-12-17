import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { OFFER_ROLES } from "@/lib/offer-services";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Withdraw one of my offers (#52). Only the provider's own — a row of another
 * provider reads as not found, so ids cannot be probed. No order references an
 * offer (the discount is written into the order's own amount), so removing it
 * changes nothing already sold.
 */
export const DELETE = withAuth<Ctx>({ roles: OFFER_ROLES }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const { count } = await prisma.campaign.deleteMany({
    where: { id, partnerId: identity.partnerId ?? "—" },
  });
  if (count === 0) return fail(ErrorCode.NOT_FOUND, 404, "العرض غير موجود", { requestId });
  return ok({ id }, { requestId });
});
