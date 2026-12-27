import { z } from "zod";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody, safeUrl } from "@/lib/validation";
import { logAction } from "@/server/services/audit";
import { storageReady } from "@/server/services/file-storage";

/**
 * Home-screen promo banners — "الإعلانات".
 *
 * The patient home rendered the same `/ads/real_clinic_banner.png` three times
 * from a `[1,2,3].map`, so running an actual campaign meant a code deploy.
 */

export const BANNER_PLACEMENTS = ["HOME", "HOMECARE"] as const;

export const bannerFields = z.object({
  title: z.string().trim().min(2, { message: "عنوان الإعلان مطلوب" }).max(80),
  subtitle: z.string().trim().max(160).nullable().optional(),
  /** A path under /public or an https:// URL — see `safeUrl`. */
  imageUrl: safeUrl.min(1, { message: "الصورة مطلوبة" }),
  /** Where the banner leads. Rendered into a <Link> on the patient home, so a
   *  `javascript:` value here would be stored XSS against every visitor. */
  href: safeUrl.nullable().optional(),
  /**
   * Which storefront shows it. The admin screen has always sent this, and the
   * strict schema had no such key — so every save from الإعلانات was a 400 and
   * no banner could be created or edited from the app.
   */
  channel: z.enum(["DIRECT", "SANAD", "COMPLEX"]).nullable().optional(),
  /** #47 — HOME carousel, or the رعاية منزلية page's banner. */
  placement: z.enum(BANNER_PLACEMENTS).default("HOME"),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(999).default(0),
  startsAt: z.coerce.date().nullable().optional(),
  endsAt: z.coerce.date().nullable().optional(),
});

/** A window that ends before it starts would render as permanently invisible
 *  with no indication why. Reject it at the boundary instead. */
const withOrderedWindow = <S extends z.ZodType<{ startsAt?: Date | null; endsAt?: Date | null }>>(
  schema: S
) =>
  schema.refine((v) => !v.startsAt || !v.endsAt || v.startsAt <= v.endsAt, {
    message: "تاريخ البداية يجب أن يسبق تاريخ الانتهاء",
    path: ["endsAt"],
  });

const createSchema = withOrderedWindow(bannerFields.strict());

export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;

  const data = await prisma.banner.findMany({
    orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
  });

  // Whether «رفع صورة» can work: the form offers the link alone when it cannot.
  return ok(data, { requestId, meta: { summary: { storageReady: storageReady() } } });
});

export const POST = withAuth({ roles: ROLES.ADMIN }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createSchema);

  const data = await prisma.$transaction(async (tx) => {
    const row = await tx.banner.create({
      // Explicit allow-list — never spread the request body into Prisma.
      data: {
        title: input.title,
        subtitle: input.subtitle ?? null,
        imageUrl: input.imageUrl,
        href: input.href ?? null,
        channel: input.channel ?? null,
        placement: input.placement,
        isActive: input.isActive,
        sortOrder: input.sortOrder,
        startsAt: input.startsAt ?? null,
        endsAt: input.endsAt ?? null,
      },
    });
    await logAction(
      { userId: identity.userId, action: "إضافة إعلان", entityType: "banner", entityId: row.id, subject: row.title },
      tx
    );
    return row;
  }, TX_OPTIONS);

  return ok(data, { status: 201, requestId });
});

export { createSchema };
