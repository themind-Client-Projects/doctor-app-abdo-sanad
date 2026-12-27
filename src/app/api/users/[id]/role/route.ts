import { z } from "zod";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { USER_ROLE_LABELS } from "@/lib/labels";
import { parseBody } from "@/lib/validation";
import { logAction } from "@/server/services/audit";
import {
  ASSIGNABLE_ROLES,
  AccountRuleError,
  assertMayChangeRole,
  canHavePassword,
  endSessions,
} from "@/server/services/user-admin";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Change a user's role — "الصلاحيات والأدوار" (req L264).
 *
 * Its own endpoint on purpose. `PATCH /api/users/[id]` rejects a `role` key
 * outright, because a privilege change must not ride along in the same request
 * that edits a phone number: it needs its own authorisation, its own guards,
 * and its own audit entry.
 *
 * A provider's role is not on offer: such an account is created with its
 * Partner row from صفحة الشركاء, and a DOCTOR made here had no partner, no
 * wallet and no contract behind it.
 */
const roleSchema = z
  .object({
    role: z.enum(ASSIGNABLE_ROLES, {
      message: "أدوار الشركاء (طبيب، مختبر، صيدلية…) تُنشأ من صفحة الشركاء",
    }),
  })
  .strict();

export const PUT = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const { role } = await parseBody(req, roleSchema);

  const target = await prisma.user.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true,
      role: true,
      name: true,
      email: true,
      phone: true,
      isActive: true,
      passwordHash: true,
      partner: { select: { name: true, deletedAt: true } },
    },
  });
  if (!target) return fail(ErrorCode.NOT_FOUND, 404, "المستخدم غير موجود", { requestId });

  const answer = (needsPassword: boolean) =>
    ok({ id: target.id, name: target.name, email: target.email, role, isActive: target.isActive, needsPassword }, { requestId });
  if (target.role === role) return answer(false);

  try {
    await assertMayChangeRole(identity.userId, target);
  } catch (error) {
    if (error instanceof AccountRuleError) {
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, error.message, { requestId });
    }
    throw error;
  }

  // Each side signs in one way only: staff by email and password, a patient by
  // the code sent to their phone. Without the contact the role needs, the
  // change would lock the person out.
  if (canHavePassword(role) && !target.email) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "أضف بريداً إلكترونياً للحساب أولاً — الموظفون يدخلون به", { requestId });
  }

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id },
      // A patient holds no password: the password sign-in does not check role.
      data: { role, ...(canHavePassword(role) ? {} : { passwordHash: null }) },
    });
    await logAction(
      {
        userId: identity.userId,
        action: `تغيير دور مستخدم من ${USER_ROLE_LABELS[target.role]} إلى ${USER_ROLE_LABELS[role]}`,
        entityType: "user",
        entityId: id,
        subject: target.name ?? target.email ?? target.phone,
        changes: { role: { from: target.role, to: role } },
      },
      tx
    );
  }, TX_OPTIONS);
  // The old role is written into every token already issued.
  await endSessions(id);

  return answer(canHavePassword(role) && !target.passwordHash);
});

export { roleSchema };
