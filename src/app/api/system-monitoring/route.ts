import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { startOfBaghdadDay } from "@/lib/time";
import { ACTIVITY_SELECT, presentActivity } from "@/server/services/activity-view";

/** Seen this recently counts as «متصل الآن» — `lastSeenAt` moves once a minute
 *  on the web and every fifteen in the app, when its token is renewed. */
const ONLINE_MS = 15 * 60_000;
const HOUR = 60 * 60_000;

/**
 * GET /api/system-monitoring — مراقبة النظام (req L247-254).
 *
 * Every figure is read from a row the platform wrote. «الجلسات النشطة» used to
 * count the `Session` table, which a cookie sign-in never writes: it was 0
 * forever, marked as measured. Backups are the database provider's and leave
 * nothing here to read, so they are reported as not measured, never as done.
 */
export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const now = Date.now();
  const dayAgo = new Date(now - 24 * HOUR);

  const pinged = Date.now();
  await prisma.$queryRaw`SELECT 1`;
  const dbLatencyMs = Date.now() - pinged;

  const [onlineNow, seenToday, openOrders, activityLast24h, errors24h, lastErrors, security, failedLogins] =
    await Promise.all([
      prisma.user.count({ where: { deletedAt: null, lastSeenAt: { gte: new Date(now - ONLINE_MS) } } }),
      prisma.user.count({ where: { deletedAt: null, lastSeenAt: { gte: startOfBaghdadDay() } } }),
      prisma.order.count({ where: { deletedAt: null, status: { notIn: ["COMPLETED", "CANCELLED"] } } }),
      prisma.activityLog.count({ where: { createdAt: { gte: dayAgo } } }),
      prisma.errorEvent.count({ where: { createdAt: { gte: dayAgo } } }),
      prisma.errorEvent.findMany({ orderBy: { createdAt: "desc" }, take: 10 }),
      // What changes who may enter: passwords, roles, accounts opened and closed.
      prisma.activityLog.findMany({
        where: { entityType: "user" },
        orderBy: { createdAt: "desc" },
        take: 15,
        select: ACTIVITY_SELECT,
      }),
      // Only the last hour is kept (`login-throttle.ts`), so only it is claimed.
      prisma.loginAttempt.count({
        where: { identifier: { startsWith: "email:" }, createdAt: { gte: new Date(now - HOUR) } },
      }),
    ]);

  return ok(
    {
      dbLatencyMs,
      onlineNow,
      seenToday,
      openOrders,
      activityLast24h,
      errors: {
        last24h: errors24h,
        latest: lastErrors.map((e) => ({
          id: e.id,
          at: e.createdAt,
          method: e.method,
          path: e.path,
          message: e.message,
          requestId: e.requestId,
        })),
      },
      security: { failedLoginsLastHour: failedLogins, latest: await presentActivity(security) },
      lastBackup: null,
    },
    { requestId }
  );
});
