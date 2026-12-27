import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody, patchOf } from "@/lib/validation";
import { changesOf, logAction } from "@/server/services/audit";
import { bannerFields } from "../route";

type Ctx = { params: Promise<{ id: string }> };

const updateSchema = patchOf(bannerFields);

export const GET = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const data = await prisma.banner.findUnique({ where: { id } });
  if (!data) return fail(ErrorCode.NOT_FOUND, 404, "الإعلان غير موجود", { requestId });
  return ok(data, { requestId });
});

export const PATCH = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, updateSchema);

  // The window has to be checked against the STORED values, not just the sent
  // ones: a PATCH that moves only `endsAt` can still invert an existing window,
  // and a partial schema has nothing to compare against on its own.
  const existing = await prisma.banner.findUnique({ where: { id } });
  if (!existing) return fail(ErrorCode.NOT_FOUND, 404, "الإعلان غير موجود", { requestId });

  const startsAt = input.startsAt === undefined ? existing.startsAt : input.startsAt;
  const endsAt = input.endsAt === undefined ? existing.endsAt : input.endsAt;
  if (startsAt && endsAt && startsAt > endsAt) {
    return fail(
      ErrorCode.VALIDATION_FAILED,
      400,
      "تاريخ البداية يجب أن يسبق تاريخ الانتهاء",
      { requestId }
    );
  }

  const data = await prisma.$transaction(async (tx) => {
    const updated = await tx.banner.update({
      where: { id },
      data: {
        title: input.title,
        subtitle: input.subtitle,
        imageUrl: input.imageUrl,
        href: input.href,
        channel: input.channel,
        placement: input.placement,
        isActive: input.isActive,
        sortOrder: input.sortOrder,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
      },
    });
    const changes = changesOf(existing, input);
    if (Object.keys(changes).length > 0) {
      await logAction(
        { userId: identity.userId, action: "تعديل إعلان", entityType: "banner", entityId: id, subject: updated.title, changes },
        tx
      );
    }
    return updated;
  }, TX_OPTIONS);

  return ok(data, { requestId });
});

export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  await prisma.$transaction(async (tx) => {
    const row = await tx.banner.delete({ where: { id } });
    await logAction(
      { userId: identity.userId, action: "حذف إعلان", entityType: "banner", entityId: id, subject: row.title },
      tx
    );
  }, TX_OPTIONS);
  return ok({ message: "تم حذف الإعلان" }, { requestId });
});

export { updateSchema };
