import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { logAction } from "@/server/services/audit";
import { PRODUCT_ROLES, PRODUCT_SELECT, catalogueOwner, createProductSchema } from "@/server/services/products";

/** The admin picks a pharmacy; a pharmacy is its own. */
async function pharmacyOf(partnerId: string | null) {
  if (!partnerId) return null;
  return prisma.partner.findFirst({
    where: { id: partnerId, type: "PHARMACY", deletedAt: null },
    select: { id: true, name: true },
  });
}

// GET — the whole catalogue, hidden products included, so they can be shown again.
export const GET = withAuth({ roles: PRODUCT_ROLES }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const pharmacy = await pharmacyOf(catalogueOwner(identity, req.nextUrl.searchParams.get("partnerId")));
  if (!pharmacy) return fail(ErrorCode.NOT_FOUND, 404, "الصيدلية غير موجودة", { requestId });

  const rows = await prisma.product.findMany({
    where: { pharmacyId: pharmacy.id },
    orderBy: [{ category: "asc" }, { name: "asc" }],
    take: 1000,
    select: PRODUCT_SELECT,
  });
  return ok(
    { pharmacy, products: rows.map(({ deletedAt, ...p }) => ({ ...p, hidden: deletedAt !== null })) },
    { requestId }
  );
});

// POST — add a product. The pharmacy is never read from the body.
export const POST = withAuth({ roles: PRODUCT_ROLES }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const pharmacy = await pharmacyOf(catalogueOwner(identity, req.nextUrl.searchParams.get("partnerId")));
  if (!pharmacy) return fail(ErrorCode.NOT_FOUND, 404, "الصيدلية غير موجودة", { requestId });
  const input = await parseBody(req, createProductSchema);

  const row = await prisma.product.create({
    data: {
      pharmacyId: pharmacy.id,
      name: input.name,
      price: input.price,
      category: input.category ?? null,
      description: input.description ?? null,
      inStock: input.inStock,
      requiresRx: input.requiresRx,
      imageUrl: input.imageUrl ?? null,
    },
    select: { id: true },
  });
  await logAction({
    userId: identity.userId,
    action: "إضافة منتج",
    entityType: "product",
    entityId: row.id,
    subject: `${input.name} — ${pharmacy.name}`,
    details: { price: input.price },
  });
  return ok(row, { status: 201, requestId });
});
