import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { orderScopeFor } from "@/lib/order-slots";
import { formatCurrency, formatDate } from "@/lib/format";
import { FIELD_ROLES, acceptedOrderIds } from "@/server/services/field-work";
import type { Identity } from "@/lib/api-auth";

type Alert = {
  id: string;
  type: "urgent" | "delay";
  title: string;
  description: string;
  timestamp: Date;
  isRead: boolean;
  /** Where the thing can be dealt with. Absent when no screen of theirs shows it. */
  href?: string;
};

/** The screen that lists this order for this caller. */
function orderHref(identity: Identity, orderNumber: string): string | undefined {
  const q = `?q=${encodeURIComponent(orderNumber)}`;
  switch (identity.role) {
    case "NURSE":
      return `/dashboard/visits${q}`;
    case "DRIVER":
      return `/dashboard/trips${q}`;
    case "LAB":
    case "PHARMACY":
    case "RADIOLOGY":
      return "/dashboard/incoming";
    case "DOCTOR":
      return "/dashboard/appointments";
    default:
      return undefined;
  }
}

/**
 * GET /api/dashboard/alerts — Active alerts (req L60-68)
 *
 * SCOPED TO THE CALLER. The two order queries had no `where` on ownership, so
 * every partner's home screen listed the platform's critical and delayed
 * orders — with patient names — including orders they have nothing to do with.
 * A lab read a nurse's patients; a driver read a clinic's. That is a PHI leak
 * on the first screen after sign-in, and it also buried each partner's own
 * alerts under other people's noise.
 *
 * `orderScopeFor` is the same rule the worklists use: a platform role sees
 * everything, a partner sees only orders in their own assignment slot, and it
 * fails closed for anyone who can hold no assignment.
 */
export const GET = withAuth({ roles: ROLES.STAFF }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;

  // A nurse or driver is not told of an order the call centre has yet to send
  // them, nor of one held before they ever said yes to it.
  const field = (FIELD_ROLES as readonly string[]).includes(identity.role);

  const [criticalOrders, held, unreadAlerts, overdueDebts] = await Promise.all([
    prisma.order.findMany({
      where: {
        AND: [
          orderScopeFor(identity),
          {
            priority: "CRITICAL",
            // CANCELLED was counted as an open urgent order, so a cancelled
            // job kept raising an alarm nobody could clear.
            status: { notIn: field ? ["COMPLETED", "CANCELLED", "NEW", "ACCEPTED", "DELAYED"] : ["COMPLETED", "CANCELLED"] },
            deletedAt: null,
          },
        ],
      },
      select: { id: true, orderNumber: true, patientName: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
    prisma.order.findMany({
      where: { AND: [orderScopeFor(identity), { status: "DELAYED", deletedAt: null }] },
      select: { id: true, orderNumber: true, patientName: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
    // The result of this query used to be discarded. It is now emitted below —
    // and scoped to the caller, since notifications are per-user and returning
    // them unfiltered would have shown every user's alerts to every user.
    prisma.notification.findMany({
      where: {
        userId: identity.userId,
        isRead: false,
        type: { in: ["critical_result", "delay", "urgent_order"] },
      },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
    // Money past its date holds up their payout, and only المالية said so.
    prisma.debt.findMany({
      where: {
        partnerId: identity.partnerId ?? "",
        status: { notIn: ["paid", "cancelled"] },
        dueDate: { lt: new Date() },
      },
      select: { id: true, amount: true, reason: true, dueDate: true },
      orderBy: { dueDate: "asc" },
      take: 5,
    }),
  ]);

  const yes = field ? await acceptedOrderIds(identity, held.map((o) => o.id)) : null;
  const delayedOrders = yes ? held.filter((o) => yes.has(o.id)) : held;

  const alerts: Alert[] = [
    ...criticalOrders.map((o) => ({
      id: o.id,
      type: "urgent" as const,
      title: "طلب عاجل",
      description: `طلب #${o.orderNumber} — ${o.patientName}`,
      timestamp: o.createdAt,
      isRead: false,
      href: orderHref(identity, o.orderNumber),
    })),
    ...delayedOrders.map((o) => ({
      id: o.id,
      type: "delay" as const,
      // `DELAYED` is «معلّق» on every screen: stopped, not late.
      title: "طلب معلّق",
      description: `طلب #${o.orderNumber} — ${o.patientName}`,
      timestamp: o.createdAt,
      isRead: false,
      href: orderHref(identity, o.orderNumber),
    })),
    ...overdueDebts.map((d) => ({
      id: d.id,
      type: "delay" as const,
      title: "مبلغ متأخر السداد",
      description: `${formatCurrency(Number(d.amount))} — ${d.reason ?? "مستحق للتطبيق"} — كان يُسدَّد قبل نهاية ${formatDate(d.dueDate)}`,
      timestamp: d.dueDate,
      isRead: false,
      href: "/dashboard/finance",
    })),
    ...unreadAlerts.map((n) => ({
      id: n.id,
      type: n.type === "delay" ? ("delay" as const) : ("urgent" as const),
      title: n.title,
      description: n.body,
      timestamp: n.createdAt,
      isRead: n.isRead,
    })),
  ];

  return ok(alerts, { requestId });
});
