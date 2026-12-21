import { withPublic } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { SUPPORT_WHATSAPP, readSetting } from "@/server/services/app-settings";

/**
 * GET /api/public/support — how a patient reaches the call centre.
 *
 * The number was typed into two pages, and it was a placeholder that belongs to
 * a real provider: patients asking for help were sent to a stranger. The owner
 * sets it in إعدادات النظام now; null means none is set, and the screens show no
 * link rather than a wrong one.
 */
export const GET = withPublic(async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  return ok({ whatsapp: await readSetting(SUPPORT_WHATSAPP) }, { requestId });
});
