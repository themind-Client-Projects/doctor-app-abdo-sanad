import { Prisma, type ServiceType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { PROVIDER_SLOT, type ProviderRole } from "@/lib/order-slots";
import { PROVIDER_SELECT, mismatchOf } from "./order-dispatch";
import { completedOrdersOf } from "./platform-figures";

/**
 * مركز توزيع المهام (req L324-382) — each kind of provider with the columns the
 * requirement lists, from what the system really holds. Nothing here is an
 * estimate: a figure with too little behind it is null and prints «—».
 *
 * Not on the list because no data exists: a driver's car, a centre's next free
 * time (radiology keeps no capacity), and a distance (out of scope).
 */

/** Fewer answers than this say nothing about how fast someone answers. */
const ENOUGH = 3;

type Hours = { from: string; to: string } | null;
const hoursOf = (v: unknown): Hours => {
  const h = v as { from?: unknown; to?: unknown } | null;
  return typeof h?.from === "string" && typeof h?.to === "string" && h.from && h.to ? { from: h.from, to: h.to } : null;
};

/** Average minutes from «تم التعيين» to the provider's own «استلمت» / «موافق». */
async function responseMinutes(ids: string[]) {
  const rows = await prisma.$queryRaw<{ id: string; minutes: number; n: number }[]>`
    SELECT w."partnerId" AS id,
           avg(extract(epoch FROM (w."receivedAt" - t."completedAt")) / 60)::float AS minutes,
           count(*)::int AS n
    FROM "IncomingWork" w
    JOIN "OrderTimeline" t ON t."orderId" = w."sourceId" AND t.step = 3
    WHERE w."sourceType" = 'order' AND w."partnerId" IN (${Prisma.join(ids)})
      AND w."receivedAt" >= t."completedAt"
    GROUP BY 1`;
  return new Map(rows.filter((r) => r.n >= ENOUGH).map((r) => [r.id, r.minutes]));
}

/** Average hours from «تم التعيين» to «تم رفع النتائج». */
async function reportHours(ids: string[]) {
  const rows = await prisma.$queryRaw<{ id: string; hours: number; n: number }[]>`
    SELECT o."assignedRadiologyId" AS id,
           avg(extract(epoch FROM (r."completedAt" - a."completedAt")) / 3600)::float AS hours,
           count(*)::int AS n
    FROM "Order" o
    JOIN "OrderTimeline" a ON a."orderId" = o.id AND a.step = 3
    JOIN "OrderTimeline" r ON r."orderId" = o.id AND r.step = 9 AND r."completedAt" >= a."completedAt"
    WHERE o."assignedRadiologyId" IN (${Prisma.join(ids)}) AND o."deletedAt" IS NULL
    GROUP BY 1`;
  return new Map(rows.filter((r) => r.n >= ENOUGH).map((r) => [r.id, r.hours]));
}

export async function dispatchBoard(
  role: ProviderRole,
  { orderId, serviceType }: {
    /** Marks and sorts by who fits this order… */
    orderId?: string;
    /** …or this service, for a phone order still being written. */
    serviceType?: ServiceType;
  }
) {
  const column = PROVIDER_SLOT[role];
  const [partners, found] = await Promise.all([
    prisma.partner.findMany({
      where: {
        type: role,
        status: "ACTIVE",
        deletedAt: null,
        user: {
          isActive: true,
          deletedAt: null,
          // A medical complex is a partner of type DOCTOR and sees no patients.
          ...(role === "DOCTOR" ? { doctorProfile: { isNot: null } } : {}),
        },
      },
      select: {
        ...PROVIDER_SELECT,
        phone: true,
        address: true,
        rating: true,
        complex: { select: { name: true } },
        user: {
          select: {
            isActive: true,
            deletedAt: true,
            lastSeenAt: true,
            area: true,
            doctorProfile: { select: { ...PROVIDER_SELECT.user.select.doctorProfile.select, specialty: { select: { name: true } } } },
          },
        },
      },
      orderBy: { name: "asc" },
    }),
    orderId
      ? prisma.order.findFirst({
          where: { id: orderId, deletedAt: null },
          select: {
            serviceType: true,
            governorate: { select: { name: true } },
            appointment: { select: { date: true, time: true, status: true } },
          },
        })
      : null,
  ]);
  if (partners.length === 0) return [];
  const order = found ?? (serviceType ? { serviceType, governorate: null, appointment: null } : null);
  const ids = partners.map((p) => p.id);

  const [load, done, response, reports, equipment, stock] = await Promise.all([
    prisma.order.groupBy({
      by: [column],
      where: {
        [column]: { in: ids },
        deletedAt: null,
        status: { in: ["ASSIGNED", "IN_TRANSIT", "ARRIVED", "IN_PROGRESS", "DELAYED"] },
      },
      _count: { _all: true },
    }),
    completedOrdersOf(ids),
    responseMinutes(ids),
    role === "RADIOLOGY" ? reportHours(ids) : new Map<string, number>(),
    role === "RADIOLOGY"
      ? prisma.radiologyEquipment.findMany({
          where: { centerId: { in: ids }, isActive: true },
          select: { centerId: true, type: true },
          distinct: ["centerId", "type"],
        })
      : [],
    role === "PHARMACY"
      ? prisma.product.groupBy({
          by: ["pharmacyId"],
          where: { pharmacyId: { in: ids }, deletedAt: null, inStock: true },
          _count: { _all: true },
        })
      : [],
  ]);
  const active = new Map(load.map((g) => [(g as Record<string, unknown>)[column] as string, g._count._all]));
  const inStock = new Map(stock.map((s) => [s.pharmacyId, s._count._all]));

  const rows = partners.map((p) => {
    // The hours of the service asked for, else the first that has any.
    const asked = p.serviceConfigs.find((c) => c.serviceType === order?.serviceType);
    const hours = hoursOf(asked?.workHours) ?? p.serviceConfigs.map((c) => hoursOf(c.workHours)).find(Boolean) ?? null;
    const delivery = p.serviceConfigs.find((c) => c.serviceType === "MEDICINE_DELIVERY");
    return {
      id: p.id,
      name: p.name,
      phone: p.phone,
      doctorId: p.user.doctorProfile?.id ?? null,
      specialty: p.user.doctorProfile?.specialty?.name ?? null,
      governorate: p.governorate?.name ?? null,
      area: p.user.area ?? null,
      address: p.address,
      complex: p.complex?.name ?? null,
      rating: p.rating > 0 ? p.rating : null,
      activeOrders: active.get(p.id) ?? 0,
      completedOrders: done.get(p.id) ?? 0,
      lastSeenAt: p.user.lastSeenAt,
      hours,
      responseMinutes: response.get(p.id) ?? null,
      reportHours: reports.get(p.id) ?? null,
      equipment: equipment.filter((e) => e.centerId === p.id).map((e) => e.type),
      productsInStock: role === "PHARMACY" ? (inStock.get(p.id) ?? 0) : null,
      delivers: role === "PHARMACY" ? delivery?.status === "ACTIVE" || delivery?.status === "REACTIVATED" : null,
      /** Why he may be the wrong one for the chosen order. Empty: he fits. */
      doubts: order ? mismatchOf(p, order) : [],
    };
  });
  // Those who fit first, then the least busy.
  return rows.sort(
    (a, b) => a.doubts.length - b.doubts.length || a.activeOrders - b.activeOrders || a.name.localeCompare(b.name, "ar")
  );
}
