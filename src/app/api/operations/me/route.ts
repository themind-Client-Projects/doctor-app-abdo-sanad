import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";

const schema = z
  .object({ availability: z.enum(["AVAILABLE", "BUSY", "ON_BREAK"], { message: "الحالة غير صالحة" }) })
  .strict();

// GET /api/operations/me — what الشريط العلوي shows (req L273-284): the
// employee's own status, and how many orders are waiting.
export const GET = withAuth({ roles: ROLES.OPERATIONS }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const [status, newOrders, heldOrders] = await Promise.all([
    prisma.employeeStatus.findUnique({ where: { userId: identity.userId }, select: { availability: true } }),
    prisma.order.count({ where: { status: "NEW", deletedAt: null } }),
    prisma.order.count({ where: { status: "DELAYED", deletedAt: null } }),
  ]);
  return ok({ availability: status?.availability ?? "AVAILABLE", newOrders, heldOrders }, { requestId });
});

// PATCH /api/operations/me — متاح / مشغول / استراحة. Colleagues see it when
// they hand an order over; the button used to change only this browser's screen.
export const PATCH = withAuth({ roles: ROLES.OPERATIONS }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { availability } = await parseBody(req, schema);
  const row = await prisma.employeeStatus.upsert({
    where: { userId: identity.userId },
    create: { userId: identity.userId, availability },
    update: { availability, lastSeen: new Date() },
    select: { availability: true },
  });
  return ok(row, { requestId });
});

export { schema };
