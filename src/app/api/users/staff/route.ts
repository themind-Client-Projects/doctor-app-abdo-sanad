import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { okList } from "@/lib/api-response";
import { presenceOf } from "@/server/services/order-dispatch";

// GET /api/users/staff — the colleagues an order can be handed to (req L321).
//
// `/api/users` is SUPER_ADMIN-only, and rightly so: it projects email and phone
// for every user. This is the same set the transfer accepts — active
// OPERATIONS and SUPER_ADMIN, never the caller — and whether each is at their
// desk, so an order is not handed to someone who went home.
export const GET = withAuth({ roles: ROLES.OPERATIONS }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;

  const staff = await prisma.user.findMany({
    where: { isActive: true, deletedAt: null, id: { not: identity.userId }, role: { in: ["OPERATIONS", "SUPER_ADMIN"] } },
    select: {
      id: true,
      name: true,
      role: true,
      isActive: true,
      lastSeenAt: true,
      employeeStatus: { select: { availability: true } },
    },
    orderBy: { name: "asc" },
  });

  const data = staff.map((u) => ({ id: u.id, name: u.name, role: u.role, presence: presenceOf(u) }));
  // Small and bounded by headcount — one page, no cursor.
  return okList(data, { nextCursor: null, hasMore: false, limit: data.length }, { requestId });
});
