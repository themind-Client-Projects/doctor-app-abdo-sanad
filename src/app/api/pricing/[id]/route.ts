import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody, patchOf } from "@/lib/validation";
import { SERVICE_TYPE_LABELS } from "@/lib/labels";
import { changesOf, logAction } from "@/server/services/audit";
import { pricingSchema } from "../schema";

type Ctx = { params: Promise<{ id: string }> };

// The service identifies the row: pointing a price at another service is a
// create, not an edit.
const updatePricingSchema = patchOf(pricingSchema.omit({ serviceType: true }));

// PUT /api/pricing/[id] — `null` clears an optional price or the discount.
export const PUT = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, updatePricingSchema);

  const before = await prisma.priceConfig.findUnique({ where: { id } });
  if (!before) return fail(ErrorCode.NOT_FOUND, 404, "السعر غير موجود", { requestId });

  const fields = {
    basePrice: input.basePrice,
    sanadPrice: input.sanadPrice,
    complexPrice: input.complexPrice,
    discountPercent: input.discountPercent,
    isActive: input.isActive,
  };
  const n = (v: { toString(): string } | null) => (v === null ? null : Number(v.toString()));

  const data = await prisma.$transaction(async (tx) => {
    const row = await tx.priceConfig.update({ where: { id }, data: fields });
    const changes = changesOf<Record<string, unknown>>(
      {
        basePrice: n(before.basePrice),
        sanadPrice: n(before.sanadPrice),
        complexPrice: n(before.complexPrice),
        discountPercent: n(before.discountPercent),
        isActive: before.isActive,
      },
      fields
    );
    if (Object.keys(changes).length > 0) {
      await logAction(
        { userId: identity.userId, action: "تعديل سعر خدمة", entityType: "price", entityId: id, subject: SERVICE_TYPE_LABELS[before.serviceType], changes },
        tx
      );
    }
    return row;
  });

  return ok(data, { requestId });
});

export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  await prisma.$transaction(async (tx) => {
    const row = await tx.priceConfig.delete({ where: { id } });
    await logAction(
      {
        userId: identity.userId,
        action: "حذف سعر خدمة",
        entityType: "price",
        entityId: id,
        subject: SERVICE_TYPE_LABELS[row.serviceType],
        details: { basePrice: Number(row.basePrice) },
      },
      tx
    );
  });
  return ok({ message: "تم الحذف" }, { requestId });
});

export { updatePricingSchema };
