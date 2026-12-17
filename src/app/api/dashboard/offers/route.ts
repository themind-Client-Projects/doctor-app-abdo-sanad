import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody, safeUrl } from "@/lib/validation";
import { OFFER_ROLES, OFFER_SERVICES_BY_ROLE } from "@/lib/offer-services";

/**
 * «عروضي» — a provider's own offers. Owner's answer #52: «إنشاء العروض يكون من
 * قِبل الأدمن (أو يرفعه المزوّد ولا يظهر إلا بعد موافقة الأدمن)».
 *
 * An offer submitted here is PENDING: it is not listed and discounts nothing
 * until the admin approves it on العروض والحملات. The provider is always the
 * signed-in one — never a partnerId from the body.
 */

const schema = z
  .object({
    name: z.string().trim().min(3, { message: "عنوان العرض مطلوب" }).max(120),
    description: z.string().trim().max(1000).optional(),
    discountType: z.enum(["PERCENTAGE", "FIXED"], { message: "نوع الخصم غير صالح" }),
    discountValue: z.number({ message: "قيمة الخصم غير صالحة" }).positive({ message: "قيمة الخصم غير صالحة" }),
    serviceType: z.string(),
    startDate: z.coerce.date({ message: "تاريخ البداية مطلوب" }),
    endDate: z.coerce.date({ message: "تاريخ الانتهاء مطلوب" }),
    imageUrl: safeUrl.nullable().optional(),
  })
  .strict();

export const GET = withAuth({ roles: OFFER_ROLES }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  if (!identity.partnerId) return ok({ offers: [], services: [] }, { requestId });
  const offers = await prisma.campaign.findMany({
    where: { partnerId: identity.partnerId },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return ok({ offers, services: OFFER_SERVICES_BY_ROLE[identity.role] ?? [] }, { requestId });
});

export const POST = withAuth({ roles: OFFER_ROLES }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  if (!identity.partnerId) {
    return fail(ErrorCode.FORBIDDEN, 403, "حسابك غير مرتبط بمزوّد خدمة", { requestId });
  }
  const input = await parseBody(req, schema);

  const allowed = OFFER_SERVICES_BY_ROLE[identity.role] ?? [];
  if (!allowed.includes(input.serviceType as never)) {
    return fail(ErrorCode.VALIDATION_FAILED, 400, "هذه الخدمة ليست من خدماتك", { requestId });
  }
  if (input.discountType === "PERCENTAGE" && input.discountValue > 100) {
    return fail(ErrorCode.VALIDATION_FAILED, 400, "نسبة الخصم لا تتجاوز 100%", { requestId });
  }
  if (input.endDate <= input.startDate) {
    return fail(ErrorCode.VALIDATION_FAILED, 400, "تاريخ الانتهاء بعد تاريخ البداية", { requestId });
  }

  const data = await prisma.campaign.create({
    data: {
      name: input.name,
      description: input.description || null,
      discountType: input.discountType,
      discountValue: input.discountValue,
      targetServices: [input.serviceType],
      startDate: input.startDate,
      endDate: input.endDate,
      imageUrl: input.imageUrl ?? null,
      partnerId: identity.partnerId,
      channel: null,
      isActive: true,
      status: "PENDING",
    },
  });
  return ok(data, { status: 201, requestId });
});
