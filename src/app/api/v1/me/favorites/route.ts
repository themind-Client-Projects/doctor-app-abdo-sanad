import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";

/**
 * المفضلات — the providers a patient saved. The profile listed this row as
 * «قريباً», with nothing behind it.
 */

// GET — my saved providers, newest first, with what a card needs to lead back
// to the provider's page.
export const GET = withAuth({ roles: ["PATIENT"] }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const rows = await prisma.favorite.findMany({
    where: { userId: identity.userId, partner: { deletedAt: null } },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      partnerId: true,
      createdAt: true,
      partner: {
        select: {
          name: true,
          type: true,
          rating: true,
          status: true,
          governorate: { select: { name: true } },
          user: {
            select: {
              image: true,
              doctorProfile: { select: { id: true, specialty: { select: { name: true } } } },
            },
          },
        },
      },
    },
  });
  return ok(
    rows.map((r) => ({
      partnerId: r.partnerId,
      name: r.partner.name,
      type: r.partner.type,
      rating: r.partner.rating,
      available: r.partner.status === "ACTIVE",
      governorate: r.partner.governorate?.name ?? null,
      image: r.partner.user.image ?? null,
      doctorProfileId: r.partner.user.doctorProfile?.id ?? null,
      specialty: r.partner.user.doctorProfile?.specialty?.name ?? null,
      savedAt: r.createdAt,
    })),
    { requestId }
  );
});

const schema = z.object({ partnerId: z.string().trim().min(1) }).strict();

// POST — save a provider. Saving one already saved is not an error: the heart
// is simply on.
export const POST = withAuth({ roles: ["PATIENT"] }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { partnerId } = await parseBody(req, schema);
  const partner = await prisma.partner.findFirst({ where: { id: partnerId, deletedAt: null }, select: { id: true } });
  if (!partner) return fail(ErrorCode.NOT_FOUND, 404, "مقدّم الخدمة غير موجود", { requestId });
  await prisma.favorite.upsert({
    where: { userId_partnerId: { userId: identity.userId, partnerId } },
    create: { userId: identity.userId, partnerId },
    update: {},
  });
  return ok({ partnerId, saved: true }, { status: 201, requestId });
});
