import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { PRODUCT_ROLES, updateProductSchema } from "@/server/services/products";

type Ctx = { params: Promise<{ id: string }> };

/**
 * PATCH — edit, mark sold out, hide or show again.
 *
 * Another pharmacy's product reads as not found, so ids cannot be probed.
 */
export const PATCH = withAuth<Ctx>({ roles: PRODUCT_ROLES }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const { hidden, ...input } = await parseBody(req, updateProductSchema);

  const { count } = await prisma.product.updateMany({
    where: { id, ...(identity.role === "SUPER_ADMIN" ? {} : { pharmacyId: identity.partnerId ?? "—" }) },
    data: { ...input, ...(hidden === undefined ? {} : { deletedAt: hidden ? new Date() : null }) },
  });
  if (count === 0) return fail(ErrorCode.NOT_FOUND, 404, "المنتج غير موجود", { requestId });
  return ok({ id }, { requestId });
});
