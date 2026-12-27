import { Prisma } from "@prisma/client";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody, patchOf } from "@/lib/validation";
import { changesOf, logAction } from "@/server/services/audit";
import { PLAN_INCLUDE } from "@/server/services/membership";
import { duplicateServiceType, planFields } from "../route";

type Ctx = { params: Promise<{ id: string }> };

const updateSchema = patchOf(planFields);

export const GET = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const data = await prisma.healthPlan.findUnique({ where: { id }, include: PLAN_INCLUDE });
  if (!data) return fail(ErrorCode.NOT_FOUND, 404, "الباقة غير موجودة", { requestId });
  return ok(data, { requestId });
});

export const PATCH = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, updateSchema);

  if (input.benefits) {
    const duplicate = duplicateServiceType(input.benefits);
    if (duplicate) {
      return fail(ErrorCode.VALIDATION_FAILED, 400, `الخدمة «${duplicate}» مكرّرة في الباقة`, {
        requestId,
      });
    }
  }

  const before = await prisma.healthPlan.findUnique({
    where: { id },
    include: { ...PLAN_INCLUDE, _count: { select: { memberships: true } } },
  });
  if (!before) return fail(ErrorCode.NOT_FOUND, 404, "الباقة غير موجودة", { requestId });
  // The code is what a sold membership's record is recognised by.
  if (input.code !== undefined && input.code !== before.code && before._count.memberships > 0) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "بيعت هذه الباقة — لا يتغيّر رمزها", { requestId });
  }

  const snapshot = (p: Pick<typeof before, keyof typeof before>) => ({
    code: p.code,
    name: p.name,
    description: p.description,
    price: Number(p.price),
    durationDays: p.durationDays,
    discountPercent: Number(p.discountPercent),
    accent: p.accent,
    icon: p.icon,
    isPopular: p.isPopular,
    isActive: p.isActive,
    isComingSoon: p.isComingSoon,
    sortOrder: p.sortOrder,
    benefits: p.benefits.map((b) => ({ label: b.label, serviceType: b.serviceType, quota: b.quota, state: b.state })),
  });

  const data = await prisma.$transaction(async (tx) => {
    // Benefits are replaced wholesale, not merged.
    //
    // The rows have no stable identity the admin form can preserve — reordering
    // and renaming are the normal edits — so a merge would have to guess which
    // submitted row is which stored row. Deleting and recreating is safe here
    // precisely BECAUSE a membership never reads them back: every live
    // membership already holds its own copy in `MembershipEntitlement`, so
    // rewriting a plan cannot alter a deal already sold.
    if (input.benefits) {
      await tx.healthPlanBenefit.deleteMany({ where: { planId: id } });
    }

    const after = await tx.healthPlan.update({
      where: { id },
      data: {
        code: input.code,
        name: input.name,
        description: input.description,
        price: input.price === undefined ? undefined : new Prisma.Decimal(input.price),
        durationDays: input.durationDays,
        discountPercent:
          input.discountPercent === undefined
            ? undefined
            : new Prisma.Decimal(input.discountPercent),
        accent: input.accent,
        icon: input.icon,
        isPopular: input.isPopular,
        isActive: input.isActive,
        isComingSoon: input.isComingSoon,
        sortOrder: input.sortOrder,
        ...(input.benefits ? { benefits: { create: input.benefits } } : {}),
      },
      include: PLAN_INCLUDE,
    });
    await logAction(
      {
        userId: identity.userId,
        action: "تعديل باقة",
        entityType: "plan",
        entityId: id,
        subject: after.name,
        changes: changesOf(snapshot(before), snapshot({ ...before, ...after })),
      },
      tx
    );
    return after;
  }, TX_OPTIONS);

  return ok(data, { requestId });
});

export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  // A plan somebody has bought is deactivated, never deleted.
  //
  // `Membership.planId` is a real foreign key, so the delete would fail at the
  // database with a constraint error — but the reason to refuse is not the
  // constraint: those rows are the record of what was sold, and a sold package
  // has to stay readable for as long as any membership points at it.
  const sold = await prisma.membership.count({ where: { planId: id } });
  if (sold > 0) {
    const data = await prisma.$transaction(async (tx) => {
      const plan = await tx.healthPlan.update({ where: { id }, data: { isActive: false }, include: PLAN_INCLUDE });
      await logAction(
        { userId: identity.userId, action: "إيقاف باقة", entityType: "plan", entityId: id, subject: plan.name },
        tx
      );
      return plan;
    });
    return ok(
      { ...data, message: `تم إيقاف الباقة — لا يمكن حذفها لوجود ${sold} عضوية مرتبطة بها` },
      { requestId }
    );
  }

  await prisma.$transaction(async (tx) => {
    const gone = await tx.healthPlan.delete({ where: { id } });
    await logAction(
      { userId: identity.userId, action: "حذف باقة", entityType: "plan", entityId: id, subject: gone.name },
      tx
    );
  });
  return ok({ message: "تم حذف الباقة" }, { requestId });
});

export { updateSchema };
