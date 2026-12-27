import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody, patchOf } from "@/lib/validation";
import { changesOf, logAction } from "@/server/services/audit";
import { specialtyFields } from "../route";

type Ctx = { params: Promise<{ id: string }> };

/**
 * `slug` is deliberately absent: it is the stable machine key clients branch on
 * and `DoctorProfile.specialtyId` resolves through. Renaming it would silently
 * orphan every doctor keyed to the old value.
 */
const updateSchema = patchOf(specialtyFields.omit({ slug: true }));

export const GET = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const data = await prisma.specialty.findUnique({
    where: { id },
    include: { _count: { select: { doctors: true } } },
  });
  if (!data) return fail(ErrorCode.NOT_FOUND, 404, "التخصص غير موجود", { requestId });
  return ok(data, { requestId });
});

export const PATCH = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, updateSchema);

  const before = await prisma.specialty.findUnique({ where: { id } });
  if (!before) return fail(ErrorCode.NOT_FOUND, 404, "التخصص غير موجود", { requestId });

  const data = await prisma.$transaction(async (tx) => {
    const updated = await tx.specialty.update({
      where: { id },
      data: {
        name: input.name,
        icon: input.icon,
        color: input.color,
        sortOrder: input.sortOrder,
        isActive: input.isActive,
      },
      include: { _count: { select: { doctors: true } } },
    });
    const changes = changesOf(before, input);
    if (Object.keys(changes).length > 0) {
      await logAction(
        { userId: identity.userId, action: "تعديل تخصص", entityType: "specialty", entityId: id, subject: updated.name, changes },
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

  const existing = await prisma.specialty.findUnique({
    where: { id },
    select: { name: true, _count: { select: { doctors: true } } },
  });
  if (!existing) return fail(ErrorCode.NOT_FOUND, 404, "التخصص غير موجود", { requestId });

  // `DoctorProfile.specialtyId` is a nullable FK, so a delete would not fail —
  // it would quietly strip the specialty off every doctor holding it, and they
  // would then match no filter on any browse page.
  if (existing._count.doctors > 0) {
    return fail(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      422,
      `لا يمكن حذف تخصص مرتبط بـ ${existing._count.doctors} طبيب — أخفِه بدلاً من ذلك`,
      { requestId }
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.specialty.delete({ where: { id } });
    await logAction(
      { userId: identity.userId, action: "حذف تخصص", entityType: "specialty", entityId: id, subject: existing.name },
      tx
    );
  }, TX_OPTIONS);
  return ok({ message: "تم حذف التخصص" }, { requestId });
});

export { updateSchema };
