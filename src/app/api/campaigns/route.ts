import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { keysetArgs, ok, okList, toPage } from "@/lib/api-response";
import { jsonValue, money, parseBody, parseQuery, safeUrl } from "@/lib/validation";
import { logAction } from "@/server/services/audit";
import { discountType, discountValue, percentageCap } from "@/server/services/coupon-rules";

/** #52 — an offer waits for the admin when a provider submits it. */
export const CAMPAIGN_STATUSES = ["APPROVED", "PENDING", "REJECTED"] as const;

const listQuerySchema = z.object({
  cursor: z.string().optional(),
  status: z.enum(CAMPAIGN_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

/** `dateish`, carrying the message this route already returned. */
const requiredDate = z.coerce.date({ message: "تاريخ البداية وتاريخ الانتهاء مطلوبان" });

/** A Prisma `Json` column: any JSON value, with `null` meaning "leave alone". */
const jsonInput = jsonValue
  .optional()
  .transform((v) => (v === undefined || v === null ? undefined : (v as Prisma.InputJsonValue)));

const createCampaignSchema = z
  .object({
    name: z.string().trim().min(1, { message: "اسم الحملة مطلوب" }),
    description: z.string().trim().max(1000).nullable().optional(),
    discountType,
    discountValue: money(discountValue),
    startDate: requiredDate,
    endDate: requiredDate,
    targetServices: jsonInput,
    /** Which storefront runs it. NULL/omitted means every channel. */
    channel: z.enum(["DIRECT", "SANAD", "COMPLEX"]).nullable().optional(),
    isActive: z.boolean().default(true),
    /** The provider running it; omitted is a platform-wide offer. */
    partnerId: z.string().trim().min(1).nullable().optional(),
    imageUrl: safeUrl.nullable().optional(),
  })
  .strict()
  // The same two rules a provider's own offer passes. Without them a mistyped
  // 200% was capped at the price — that is, free for everyone.
  .refine(percentageCap, { message: "نسبة الخصم لا تتجاوز 100%", path: ["discountValue"] })
  .refine((v) => v.endDate > v.startDate, { message: "تاريخ الانتهاء بعد تاريخ البداية", path: ["endDate"] });

// GET /api/campaigns — was unbounded: campaigns are kept after they end, so the
// list grows with every marketing push.
export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { cursor, limit, status } = parseQuery(req.nextUrl.searchParams, listQuerySchema);
  const keyset = keysetArgs(cursor, limit);

  const rows = await prisma.campaign.findMany({
    where: { ...(keyset.where ?? {}), ...(status ? { status } : {}) },
    include: { partner: { select: { id: true, name: true, type: true } } },
    orderBy: keyset.orderBy,
    take: keyset.take,
  });

  const { items, page } = toPage(rows, limit);
  return okList(items, page, { requestId });
});

// POST /api/campaigns — the body used to be spread straight into create.
export const POST = withAuth({ roles: ROLES.ADMIN }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createCampaignSchema);

  const data = await prisma.$transaction(async (tx) => {
    const campaign = await tx.campaign.create({
    // Explicit allow-list — never spread the request body into Prisma.
    data: {
      name: input.name,
      description: input.description || null,
      discountType: input.discountType,
      discountValue: input.discountValue,
      startDate: input.startDate,
      endDate: input.endDate,
      targetServices: input.targetServices,
      channel: input.channel ?? null,
      isActive: input.isActive,
      partnerId: input.partnerId ?? null,
      imageUrl: input.imageUrl ?? null,
      // The admin's own offer needs no approval.
      status: "APPROVED",
    },
  });
    await logAction(
      {
        userId: identity.userId,
        action: "إضافة عرض",
        entityType: "campaign",
        entityId: campaign.id,
        subject: campaign.name,
        details: { discountType: input.discountType, discountValue: input.discountValue },
      },
      tx
    );
    return campaign;
  });

  return ok(data, { status: 201, requestId });
});

export { listQuerySchema };
export { createCampaignSchema };
