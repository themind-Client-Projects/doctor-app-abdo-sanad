import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { PARTNER_TYPE_LABELS, SERVICE_TYPE_LABELS, USER_ROLE_LABELS, labelOf } from "@/lib/labels";
import { publicPhone } from "@/lib/phone";
import { searchOrderIds, searchUserIds } from "@/server/services/order-board";
import { searchPartnerIds } from "@/server/services/search-ids";

const HITS = 5;

/** The dispatch tab each kind of provider is on. */
const TAB: Record<string, string> = {
  DOCTOR: "doctor",
  NURSE: "nurse",
  DRIVER: "driver",
  LAB: "lab",
  RADIOLOGY: "radiology",
  PHARMACY: "pharmacy",
};

// GET /api/search?q=... — البحث الشامل (req L282)
//
// Platform roles only: this is a directory of every patient's name and phone,
// every order and every partner. Under ROLES.STAFF a delivery driver could look
// up any patient by name.
//
// Every result opens a screen its reader may open. Partners and people led to
// /admin, which turned the employee away; the employee gets the dispatch list
// and the patient's orders, the owner the admin screens.
export const GET = withAuth({ roles: ROLES.OPERATIONS }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const q = req.nextUrl.searchParams.get("q")?.trim().slice(0, 80);
  // Too short to search — an empty result set, not an error. Status unchanged.
  if (!q || q.length < 2) return ok([], { requestId });
  const owner = identity.role === "SUPER_ADMIN";

  const [orderIds, partnerIds, userIds] = await Promise.all([searchOrderIds(q), searchPartnerIds(q), searchUserIds(q)]);
  const people: Prisma.UserWhereInput = { id: { in: userIds ?? [] }, deletedAt: null, ...(owner ? {} : { role: "PATIENT" }) };
  const [orders, partners, users] = await Promise.all([
    prisma.order.findMany({
      where: { id: { in: orderIds ?? [] }, deletedAt: null },
      select: { id: true, orderNumber: true, patientName: true, serviceType: true },
      orderBy: { createdAt: "desc" },
      take: HITS,
    }),
    prisma.partner.findMany({
      where: { OR: [{ id: { in: partnerIds ?? [] } }, { phone: { contains: q } }], deletedAt: null },
      select: { id: true, name: true, type: true, governorate: { select: { name: true } } },
      take: HITS,
    }),
    prisma.user.findMany({
      where: people,
      select: { id: true, name: true, role: true, phone: true },
      take: HITS,
    }),
  ]);

  const results = [
    ...orders.map((o) => ({
      type: "order" as const,
      id: o.id,
      title: `طلب #${o.orderNumber}`,
      subtitle: `${o.patientName} — ${labelOf(SERVICE_TYPE_LABELS, o.serviceType)}`,
      href: `/operations/tracking?order=${o.id}`,
    })),
    ...partners.map((p) => ({
      type: "partner" as const,
      id: p.id,
      title: p.name,
      subtitle: [labelOf(PARTNER_TYPE_LABELS, p.type), p.governorate?.name].filter(Boolean).join(" — "),
      href: owner
        ? `/admin/partners/${p.id}`
        : `/operations/dispatch?tab=${TAB[p.type] ?? "nurse"}&q=${encodeURIComponent(p.name)}`,
    })),
    ...users.map((u) => ({
      type: "patient" as const,
      id: u.id,
      title: u.name || publicPhone(u.phone) || "مستخدم",
      subtitle: [labelOf(USER_ROLE_LABELS, u.role), publicPhone(u.phone)].filter(Boolean).join(" — "),
      href: owner
        ? `/admin/users?q=${encodeURIComponent(u.name || u.phone || "")}`
        : `/operations/orders?q=${encodeURIComponent(u.phone || u.name || "")}`,
    })),
  ];

  return ok(results, { requestId });
});
