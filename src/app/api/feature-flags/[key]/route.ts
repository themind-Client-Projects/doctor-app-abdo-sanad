import { z } from "zod";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { money, parseBody } from "@/lib/validation";
import { changesOf, logAction } from "@/server/services/audit";

type Ctx = { params: Promise<{ key: string }> };

/**
 * `key`, `label`, `group` and `description` are all absent: they describe a
 * switch the code branches on, so renaming one from the UI would detach the
 * toggle from the behaviour it controls. Only the state is editable.
 */
const updateSchema = z
  .object({
    isEnabled: z.boolean().optional(),
    // Never null: an emptied price made the taxi's nurse free of charge.
    numericValue: money(z.number({ message: "أدخل السعر" }).nonnegative({ message: "السعر لا يقل عن صفر" })).optional(),
  })
  .strict();

export const PATCH = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { key } = await params;
  const input = await parseBody(req, updateSchema);

  const existing = await prisma.featureFlag.findUnique({ where: { key } });
  if (!existing) return fail(ErrorCode.NOT_FOUND, 404, "الخيار غير موجود", { requestId });

  const data = await prisma.$transaction(async (tx) => {
    const updated = await tx.featureFlag.update({
      where: { key },
      data: { isEnabled: input.isEnabled, numericValue: input.numericValue },
    });
    // Switching a payment or booking behaviour for every user is exactly the
    // change you need to be able to attribute later.
    const changes = changesOf(
      { isEnabled: existing.isEnabled, numericValue: existing.numericValue === null ? null : Number(existing.numericValue) },
      input
    );
    if (Object.keys(changes).length > 0) {
      await logAction(
        { userId: identity.userId, action: "تغيير خيار نظام", entityType: "feature_flag", entityId: key, subject: existing.label, changes },
        tx
      );
    }
    return updated;
  }, TX_OPTIONS);

  return ok(data, { requestId });
});

export { updateSchema };
