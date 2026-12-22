import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { ROLES, isPlatformRole, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { ACTIVITY_SELECT, presentActivity } from "@/server/services/activity-view";
import type { ActivityItem } from "@/types/dashboard";

// GET /api/dashboard/recent-activity — Recent activity feed (req L70-76)
export const GET = withAuth({ roles: ROLES.STAFF }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;

  // The platform's audit trail — who changed pricing, who suspended a partner,
  // named. Every staff role could read all of it. A partner sees their own
  // actions, which is what the widget on their dashboard is for; the full feed
  // stays with the platform roles.
  const where: Prisma.ActivityLogWhereInput = isPlatformRole(identity.role)
    ? {}
    : { userId: identity.userId };

  const rows = await prisma.activityLog.findMany({
    where,
    select: ACTIVITY_SELECT,
    orderBy: { createdAt: "desc" },
    take: 10,
  });

  // Through the same presenter as the owner's سجل النشاطات: the sentence alone
  // printed «تسجيل تحصيل نقدي لطلب» ten times over with nothing to tell one
  // order from another, and old rows as their code.
  //
  // Annotated, so tsc holds this route to what the widget reads.
  const own = !isPlatformRole(identity.role);
  const activities: ActivityItem[] = (await presentActivity(rows)).map((r) => ({
    id: r.id,
    action: r.action,
    subject: r.subject ?? undefined,
    details: r.lines.join(" · ") || undefined,
    timestamp: r.at,
    // On a partner's own feed every line is theirs; naming them ten times is noise.
    userName: own ? undefined : (r.user?.name ?? undefined),
  }));

  return ok(activities, { requestId });
});
