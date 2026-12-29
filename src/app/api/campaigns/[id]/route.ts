import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { dateish, jsonValue, money, nonEmpty, parseBody, safeUrl } from "@/lib/validation";
import { changesOf, logAction } from "@/server/services/audit";
import { discountType, discountValue, percentageCap } from "@/server/services/coupon-rules";
import { noticeCreated } from "@/server/services/patient-notices";

type Ctx = { params: Promise<{ id: string }> };

/** A Prisma `Json` column: any JSON value, with `null` meaning "leave alone". */
const jsonInput = jsonValue
  .optional()
  .transform((v) => (v === undefined || v === null ? undefined : (v as Prisma.InputJsonValue)));

const updateCampaignSchema = z
  .object({
    name: nonEmpty.optional(),
    /** Null clears it. */
    description: z.string().trim().max(1000).nullable().optional(),
    discountType: discountType.optional(),
    discountValue: money(discountValue).optional(),
    startDate: dateish.optional(),
    endDate: dateish.optional(),
    targetServices: jsonInput,
    /** Which storefront runs it. NULL/omitted means every channel. */
    channel: z.enum(["DIRECT", "SANAD", "COMPLEX"]).nullable().optional(),
    isActive: z.boolean().optional(),
    partnerId: z.string().trim().min(1).nullable().optional(),
    imageUrl: safeUrl.nullable().optional(),
    /** #52 — approve or reject a provider's offer. */
    status: z.enum(["APPROVED", "PENDING", "REJECTED"]).optional(),
    reviewNote: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

const NOT_FOUND = "العرض غير موجود";

/** What was decided about a provider's own offer, in their notices. */
async function tellProvider(
  tx: Prisma.TransactionClient,
  offer: { partnerId: string | null; name: string },
  title: string,
  note?: string | null
) {
  if (!offer.partnerId) return;
  const partner = await tx.partner.findUnique({ where: { id: offer.partnerId }, select: { userId: true } });
  if (!partner) return;
  const { id } = await tx.notification.create({
    data: { userId: partner.userId, title, body: [offer.name, note].filter(Boolean).join(" — "), type: "offer" },
    select: { id: true },
  });
  noticeCreated.listener?.(id);
}

// PUT /api/campaigns/[id] — edit an offer, or review a provider's.
export const PUT = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, updateCampaignSchema);

  const before = await prisma.campaign.findUnique({ where: { id } });
  if (!before) return fail(ErrorCode.NOT_FOUND, 404, NOT_FOUND, { requestId });

  // Checked against the MERGED result: changing only the type of a 5,000 د.ع
  // offer to a percentage would otherwise slip 5000% through. A review sends
  // neither, and is not refused for how the offer was written.
  if (input.discountType !== undefined || input.discountValue !== undefined) {
    const merged = {
      discountType: input.discountType ?? before.discountType,
      discountValue: input.discountValue ?? Number(before.discountValue),
    };
    if (!percentageCap(merged)) {
      return fail(ErrorCode.VALIDATION_FAILED, 400, "نسبة الخصم لا تتجاوز 100%", { requestId });
    }
  }
  if (input.startDate || input.endDate) {
    if ((input.endDate ?? before.endDate) <= (input.startDate ?? before.startDate)) {
      return fail(ErrorCode.VALIDATION_FAILED, 400, "تاريخ الانتهاء بعد تاريخ البداية", { requestId });
    }
  }

  const snapshot = (c: typeof before) => ({
    name: c.name,
    description: c.description,
    discountType: c.discountType,
    discountValue: Number(c.discountValue),
    startDate: c.startDate.toISOString(),
    endDate: c.endDate.toISOString(),
    targetServices: c.targetServices,
    channel: c.channel,
    isActive: c.isActive,
    partnerId: c.partnerId,
    imageUrl: c.imageUrl,
    status: c.status,
  });

  const data = await prisma.$transaction(async (tx) => {
    const after = await tx.campaign.update({
      where: { id },
      // Explicit allow-list — never spread the request body into Prisma.
      data: {
        name: input.name,
        description: input.description === "" ? null : input.description,
        discountType: input.discountType,
        discountValue: input.discountValue,
        startDate: input.startDate,
        endDate: input.endDate,
        targetServices: input.targetServices,
        // `undefined` leaves it: a review (status only) must not wipe the
        // channel the provider chose.
        channel: input.channel,
        isActive: input.isActive,
        partnerId: input.partnerId,
        imageUrl: input.imageUrl,
        status: input.status,
        reviewNote: input.reviewNote,
      },
    });
    const reviewed = after.status !== before.status;
    await logAction(
      {
        userId: identity.userId,
        action: !reviewed
          ? "تعديل عرض"
          : after.status === "APPROVED"
            ? "موافقة على عرض"
            : after.status === "REJECTED"
              ? "رفض عرض"
              : "إعادة عرض للمراجعة",
        entityType: "campaign",
        entityId: id,
        subject: after.name,
        changes: changesOf(snapshot(before), snapshot(after)),
        details: reviewed && after.reviewNote ? { reason: after.reviewNote } : undefined,
      },
      tx
    );
    if (reviewed && after.status !== "PENDING") {
      const approved = after.status === "APPROVED";
      await tellProvider(tx, after, approved ? "وافقت الإدارة على عرضك" : "رُفض عرضك", input.reviewNote);
    }
    return after;
  });

  return ok(data, { requestId });
});

export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  await prisma.$transaction(async (tx) => {
    const gone = await tx.campaign.delete({ where: { id } });
    await logAction(
      { userId: identity.userId, action: "حذف عرض", entityType: "campaign", entityId: id, subject: gone.name },
      tx
    );
    await tellProvider(tx, gone, "حذفت الإدارة عرضك");
  });
  return ok({ message: "تم حذف العرض" }, { requestId });
});

export { updateCampaignSchema };
