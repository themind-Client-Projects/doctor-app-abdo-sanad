import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { SERVICE_TYPE_LABELS } from "@/lib/labels";
import { logAction } from "@/server/services/audit";
import { pricingSchema } from "./schema";

// GET /api/pricing — NOT cursor-paginated: `serviceType` is @unique, so the
// table holds at most one row per member of the ServiceType enum (14 today).
// Ordered by it, or a row moved to the bottom of the table when it was edited.
export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  return ok(await prisma.priceConfig.findMany({ orderBy: { serviceType: "asc" } }), { requestId });
});

export const POST = withAuth({ roles: ROLES.ADMIN }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, pricingSchema);

  // One row per service, enforced by @unique. Checked here so the answer names
  // the actual problem — "this service already has a price, edit it" — instead
  // of surfacing a constraint violation the admin cannot act on.
  const existing = await prisma.priceConfig.findUnique({
    where: { serviceType: input.serviceType },
    select: { id: true },
  });
  if (existing) {
    return fail(
      ErrorCode.DUPLICATE_RESOURCE,
      409,
      "هذه الخدمة لديها سعر بالفعل — عدّله بدلاً من إضافة سعر جديد",
      { requestId }
    );
  }

  const data = await prisma.$transaction(async (tx) => {
    const row = await tx.priceConfig.create({
      // Explicit allow-list — never spread the request body into Prisma.
      data: {
        serviceType: input.serviceType,
        basePrice: input.basePrice,
        sanadPrice: input.sanadPrice ?? null,
        complexPrice: input.complexPrice ?? null,
        discountPercent: input.discountPercent ?? null,
        isActive: input.isActive,
      },
    });
    await logAction(
      {
        userId: identity.userId,
        action: "إضافة سعر خدمة",
        entityType: "price",
        entityId: row.id,
        subject: SERVICE_TYPE_LABELS[input.serviceType],
        details: { basePrice: input.basePrice, sanadPrice: input.sanadPrice, complexPrice: input.complexPrice, discountPercent: input.discountPercent },
      },
      tx
    );
    return row;
  });

  return ok(data, { status: 201, requestId });
});
