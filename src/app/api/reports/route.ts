import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import { unsettledOrderWhere } from "@/server/services/commission";
import { periodWhere, rankComplexes, rankPartners, settledMoney } from "@/server/services/platform-figures";
import { ONLINE_CALL } from "@/server/services/online-calls";

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const querySchema = z
  .object({
    from: z.preprocess(emptyToUndefined, z.coerce.date({ message: "تاريخ البداية غير صالح" }).optional()),
    to: z.preprocess(emptyToUndefined, z.coerce.date({ message: "تاريخ النهاية غير صالح" }).optional()),
  })
  .strict()
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: "تاريخ البداية يجب أن يسبق تاريخ النهاية",
    path: ["to"],
  });

/**
 * GET /api/reports — التقارير (req L255-264), all nine, for ONE period.
 *
 * Orders were this month's while revenue, profit and satisfaction were all
 * time, side by side with nothing on screen saying so. The period applies to
 * everything now: orders and ratings by the day they were made, money by the
 * day it was settled. The one exception is what still waits to be settled —
 * a backlog has no period, and the screen labels it «الآن».
 */
export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const period = parseQuery(req.nextUrl.searchParams, querySchema);
  const within = periodWhere(period);
  const placed = { deletedAt: null, ...(within ? { createdAt: within } : {}) };

  const [
    money,
    byStatus,
    sanadByStatus,
    satisfaction,
    sanadSatisfaction,
    sanadSessions,
    doctors,
    labs,
    pharmacies,
    complexes,
    reversed,
    unsettled,
  ] = await Promise.all([
    settledMoney(period),
    prisma.order.groupBy({ by: ["status"], where: placed, _count: { _all: true } }),
    prisma.order.groupBy({ by: ["status"], where: { ...placed, source: "SANAD" }, _count: { _all: true } }),
    prisma.patientFeedback.aggregate({
      where: within ? { createdAt: within } : {},
      _avg: { rating: true },
      _count: true,
    }),
    prisma.patientFeedback.aggregate({
      where: { ...(within ? { createdAt: within } : {}), order: { source: "SANAD" } },
      _avg: { rating: true },
      _count: true,
    }),
    // Calls held in the period: the visit's own day, not the day it was booked.
    prisma.appointment.count({ where: { ...ONLINE_CALL, status: "completed", ...(within ? { date: within } : {}) } }),
    rankPartners("DOCTOR", period),
    rankPartners("LAB", period),
    rankPartners("PHARMACY", period),
    rankComplexes(period),
    prisma.orderSettlement.aggregate({
      where: { status: "REVERSED", ...(within ? { reversedAt: within } : {}) },
      _sum: { totalAmount: true },
      _count: true,
    }),
    prisma.order.aggregate({ where: unsettledOrderWhere(), _sum: { totalAmount: true }, _count: true }),
  ]);

  const tally = (rows: { status: string; _count: { _all: number } }[]) => {
    const of = (s: string) => rows.find((r) => r.status === s)?._count._all ?? 0;
    const total = rows.reduce((a, r) => a + r._count._all, 0);
    const completed = of("COMPLETED");
    const cancelled = of("CANCELLED");
    return { total, completed, cancelled, open: total - completed - cancelled };
  };
  const rating = (a: { _avg: { rating: number | null }; _count: number }) => ({
    average: a._avg.rating === null ? null : Math.round(a._avg.rating * 100) / 100,
    count: a._count,
  });

  return ok(
    {
      revenue: money.revenue,
      profit: money.profit,
      packages: money.packages,
      orders: tally(byStatus),
      satisfaction: rating(satisfaction),
      topDoctors: doctors,
      topLabs: labs,
      topPharmacies: pharmacies,
      topComplexes: complexes,
      sanad: {
        orders: tally(sanadByStatus),
        revenue: money.byChannel.find((c) => c.key === "SANAD")?.revenue ?? 0,
        sessions: sanadSessions,
        satisfaction: rating(sanadSatisfaction),
      },
      revenueByService: money.byService,
      revenueByDay: money.byDay.map((d) => ({ date: d.key, revenue: d.revenue, settlements: d.orders })),
      settlements: {
        settledCount: money.settlements,
        settledAmount: money.revenue,
        reversedCount: reversed._count,
        reversedAmount: Number(reversed._sum.totalAmount ?? 0),
        pendingCount: unsettled._count,
        pendingAmount: Number(unsettled._sum.totalAmount ?? 0),
      },
    },
    { requestId }
  );
});

export { querySchema };
