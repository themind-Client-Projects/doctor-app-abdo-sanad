import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { changesOf, logAction } from "@/server/services/audit";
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

  const before = await prisma.product.findFirst({
    where: { id, ...(identity.role === "SUPER_ADMIN" ? {} : { pharmacyId: identity.partnerId ?? "—" }) },
    include: { pharmacy: { select: { name: true } } },
  });
  if (!before) return fail(ErrorCode.NOT_FOUND, 404, "المنتج غير موجود", { requestId });

  await prisma.$transaction(async (tx) => {
    await tx.product.update({
      where: { id },
      data: { ...input, ...(hidden === undefined ? {} : { deletedAt: hidden ? new Date() : null }) },
    });
    const changes = changesOf<Record<string, unknown>>(
      { ...before, price: Number(before.price), hidden: before.deletedAt !== null },
      { ...input, hidden }
    );
    if (Object.keys(changes).length === 0) return;
    await logAction(
      {
        userId: identity.userId,
        action: "تعديل منتج",
        entityType: "product",
        entityId: id,
        subject: `${input.name ?? before.name} — ${before.pharmacy.name}`,
        changes,
      },
      tx
    );
  });
  return ok({ id }, { requestId });
});
