import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { PROVIDER_SLOTS_IN_PRECEDENCE } from "@/lib/order-slots";

/** How far ahead an ending contract is worth the owner's attention. */
const CONTRACT_DAYS = 30;

/**
 * GET /api/dashboard/admin-inbox — what is waiting for the owner, right now.
 *
 * The header's bell led to the system-monitoring screen, and nothing told the
 * owner that a partner, a donor or an offer sat waiting for approval. Counted
 * from the rows themselves, so an item leaves the list when the work is done —
 * there is nothing to mark as read.
 */
export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const now = new Date();
  const contractsUntil = new Date(now.getTime() + CONTRACT_DAYS * 86_400_000);
  const ending = {
    isActive: true,
    endDate: { gte: now, lte: contractsUntil },
    partner: { deletedAt: null },
  };

  const [partners, donors, offers, files, held, unassigned, contracts, firstContract] = await Promise.all([
    prisma.partner.count({ where: { status: "PENDING", deletedAt: null } }),
    prisma.bloodBankRequest.count({
      where: { requestType: "DONOR", approvedAt: null, status: { not: "cancelled" } },
    }),
    prisma.campaign.count({ where: { status: "PENDING" } }),
    prisma.storedFile.count({ where: { status: "PENDING", deletedAt: null } }),
    prisma.order.count({ where: { status: "DELAYED", deletedAt: null } }),
    // Still open, not on hold, and nobody named to do it.
    prisma.order.count({
      where: {
        deletedAt: null,
        status: { in: ["NEW", "ACCEPTED"] },
        AND: PROVIDER_SLOTS_IN_PRECEDENCE.map((slot) => ({ [slot]: null })),
      },
    }),
    prisma.contract.count({ where: ending }),
    prisma.contract.findFirst({ where: ending, orderBy: { endDate: "asc" }, select: { partnerId: true } }),
  ]);

  const items = [
    { key: "partners", label: "شركاء بانتظار التفعيل", count: partners, href: "/admin/partners" },
    { key: "files", label: "صور وقوائم أسعار بانتظار الاعتماد", count: files, href: "/admin/files" },
    { key: "offers", label: "عروض شركاء بانتظار الاعتماد", count: offers, href: "/admin/offers" },
    {
      key: "donors",
      label: "متبرعون بانتظار الاعتماد",
      count: donors,
      href: "/admin/blood-bank?kind=pending",
    },
    { key: "unassigned", label: "طلبات بلا مزوّد", count: unassigned, href: "/operations/orders" },
    { key: "held", label: "طلبات معلّقة/متأخرة", count: held, href: "/operations/orders" },
    {
      key: "contracts",
      label: `عقود تنتهي خلال ${CONTRACT_DAYS} يوماً`,
      count: contracts,
      // One contract opens its partner; several open the list.
      href: contracts === 1 && firstContract ? `/admin/partners/${firstContract.partnerId}` : "/admin/partners",
    },
  ].filter((i) => i.count > 0);

  return ok({ items, total: items.reduce((a, i) => a + i.count, 0) }, { requestId });
});
