import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { LIVE_SERVICE_STATUSES, SERVICE_TYPE_KEYS } from "@/lib/labels";
import { baghdadDayKey, startOfBaghdadDay, startOfBaghdadDayOffset } from "@/lib/time";
import { ACTIVITY_SELECT, presentActivity } from "@/server/services/activity-view";
import { settledMoney, topEarners } from "@/server/services/platform-figures";
import { setupGaps } from "@/server/services/setup-gaps";

/**
 * GET /api/dashboard/admin-overview — the Super Admin Command Center
 * (req L117-127).
 *
 * The owner's alone: it carries the platform's revenue and profit, and was
 * readable by every operations employee.
 *
 * Money comes from `platform-figures.ts` and nowhere else, so every panel that
 * says «إيراد» means settled orders.
 */

const TREND_DAYS = 7;
const OPEN = ["NEW", "ACCEPTED", "ASSIGNED", "IN_TRANSIT", "ARRIVED", "IN_PROGRESS"] as const;

/** Percent change, or null when there is no baseline to compare against. */
function change(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;

  const today = startOfBaghdadDay();
  const yesterday = startOfBaghdadDayOffset(1);
  const trendStart = startOfBaghdadDayOffset(TREND_DAYS - 1);

  const [
    totalUsers,
    patients,
    activeToday,
    ordersToday,
    ordersYesterday,
    ordersByStatus,
    ordersByChannel,
    allTime,
    trend,
    topPartners,
    satisfaction,
    partnersByStatus,
    partnersByChannel,
    services,
    patientWallets,
    featureFlags,
    recentActivity,
    gaps,
  ] = await Promise.all([
    prisma.user.count({ where: { deletedAt: null } }),
    prisma.user.count({ where: { deletedAt: null, role: "PATIENT" } }),
    prisma.user.count({ where: { deletedAt: null, lastSeenAt: { gte: today } } }),
    prisma.order.count({ where: { deletedAt: null, createdAt: { gte: today } } }),
    prisma.order.count({ where: { deletedAt: null, createdAt: { gte: yesterday, lt: today } } }),
    prisma.order.groupBy({ by: ["status"], _count: { _all: true }, where: { deletedAt: null } }),
    prisma.order.groupBy({ by: ["source"], _count: { _all: true }, where: { deletedAt: null } }),
    settledMoney({}),
    settledMoney({ from: trendStart }),
    topEarners({}),
    prisma.patientFeedback.aggregate({ _avg: { rating: true }, _count: true }),
    prisma.partner.groupBy({ by: ["status"], _count: { _all: true }, where: { deletedAt: null } }),
    // Where a patient would find them today: a suspended or unapproved partner
    // keeps their channel rows, and was counted as selling there.
    prisma.partnerChannel.groupBy({
      by: ["channel"],
      where: { status: { not: "SUSPENDED" }, partner: { deletedAt: null, status: "ACTIVE" } },
      _count: { _all: true },
    }),
    prisma.serviceConfig.findMany({
      where: { partner: { deletedAt: null } },
      select: { serviceType: true, status: true, partner: { select: { status: true } } },
    }),
    // Money the platform is holding on behalf of patients — a liability.
    prisma.patientWallet.aggregate({ _sum: { balance: true }, _count: true }),
    prisma.featureFlag.findMany({
      select: { key: true, label: true, isEnabled: true },
      orderBy: { group: "asc" },
    }),
    prisma.activityLog.findMany({ orderBy: { createdAt: "desc" }, take: 6, select: ACTIVITY_SELECT }),
    setupGaps(),
  ]);

  const countOf = (status: string) => ordersByStatus.find((r) => r.status === status)?._count._all ?? 0;
  const totalOrders = ordersByStatus.reduce((a, r) => a + r._count._all, 0);
  const completed = countOf("COMPLETED");
  const totalPartners = partnersByStatus.reduce((a, r) => a + r._count._all, 0);

  const settledOn = new Map(trend.byDay.map((d) => [d.key, d]));
  const live: readonly string[] = LIVE_SERVICE_STATUSES;

  return ok(
    {
      kpis: {
        ordersToday: { value: ordersToday, change: change(ordersToday, ordersYesterday) },
        activeOrders: { value: OPEN.reduce((a, s) => a + countOf(s), 0) },
        // The operations dashboard's own «متأخرة»: an order put on hold.
        heldOrders: { value: countOf("DELAYED") },
        totalOrders: { value: totalOrders },
        totalRevenue: { value: allTime.revenue },
        platformProfit: { value: allTime.profit },
        packages: { value: allTime.packages.revenue, count: allTime.packages.sold },
        patients: { value: patients },
        activeUsersToday: { value: activeToday },
        totalUsers: { value: totalUsers },
        satisfaction: {
          value: satisfaction._avg.rating ? Math.round(satisfaction._avg.rating * 10) / 10 : null,
          count: satisfaction._count,
        },
      },

      ordersByStatus: ordersByStatus
        .map((r) => ({ status: r.status, count: r._count._all }))
        .sort((a, b) => b.count - a.count),

      partnersByStatus: partnersByStatus
        .map((r) => ({
          status: r.status,
          count: r._count._all,
          percent: totalPartners ? Math.round((r._count._all / totalPartners) * 100) : 0,
        }))
        .sort((a, b) => b.count - a.count),

      revenueByService: allTime.byService,

      // Orders placed and money settled are different questions, side by side:
      // سند's discounts can give it the most orders and the least revenue.
      byChannel: ordersByChannel
        .map((r) => ({
          channel: r.source,
          orders: r._count._all,
          revenue: allTime.byChannel.find((c) => c.key === r.source)?.revenue ?? 0,
          partners: partnersByChannel.find((p) => p.channel === r.source)?._count._all ?? 0,
        }))
        .sort((a, b) => b.revenue - a.revenue),

      revenueTrend: Array.from({ length: TREND_DAYS }, (_, i) => {
        const date = baghdadDayKey(new Date(trendStart.getTime() + i * 86_400_000));
        return { date, revenue: settledOn.get(date)?.revenue ?? 0 };
      }),

      topPartners,

      // «حالة جميع الخدمات» — every service, so one nobody offers is visible as
      // exactly that. Live means switched on AND offered by an active partner.
      services: SERVICE_TYPE_KEYS.map((type) => {
        const rows = services.filter((s) => s.serviceType === type);
        return {
          serviceType: type,
          live: rows.filter((s) => live.includes(s.status) && s.partner.status === "ACTIVE").length,
          total: rows.length,
        };
      }),

      patientWallets: {
        count: patientWallets._count,
        totalBalance: Number(patientWallets._sum.balance ?? 0),
      },
      featureFlags,
      setupGaps: gaps,
      recentActivity: (await presentActivity(recentActivity)).map((a) => ({
        id: a.id,
        action: a.action,
        subject: a.subject,
        at: a.at,
        user: a.user?.name ?? null,
      })),
      completion: {
        total: totalOrders,
        completed,
        rate: totalOrders ? Math.round((completed / totalOrders) * 1000) / 10 : null,
      },
    },
    { requestId }
  );
});
