import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";

// POST /api/v1/me/notifications/read-all — «تحديد الكل كمقروء», the caller's own.
export const POST = withAuth({}, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { count } = await prisma.notification.updateMany({
    where: { userId: identity.userId, isRead: false },
    data: { isRead: true },
  });
  return ok({ marked: count }, { requestId });
});
