import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { normalizePhone } from "@/lib/phone";
import { SUPPORT_WHATSAPP, readSetting, writeSetting } from "@/server/services/app-settings";

const schema = z.object({ whatsapp: z.string().trim().max(24) }).strict();

// GET /api/settings/support — the number patients are sent to.
export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  return ok({ whatsapp: await readSetting(SUPPORT_WHATSAPP) }, { requestId });
});

// PUT /api/settings/support — empty clears it, and the app hides its links.
export const PUT = withAuth({ roles: ROLES.ADMIN }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { whatsapp } = await parseBody(req, schema);
  const number = whatsapp === "" ? null : normalizePhone(whatsapp);
  if (whatsapp !== "" && !number) {
    return fail(ErrorCode.VALIDATION_FAILED, 400, "رقم واتساب غير صالح — مثال: 07701234567", { requestId });
  }
  const value = await writeSetting(SUPPORT_WHATSAPP, number);
  await prisma.activityLog.create({
    data: {
      userId: identity.userId,
      action: value ? "تحديث رقم الدعم" : "إزالة رقم الدعم",
      entityType: "app_setting",
      entityId: SUPPORT_WHATSAPP,
    },
  });
  return ok({ whatsapp: value }, { requestId });
});
