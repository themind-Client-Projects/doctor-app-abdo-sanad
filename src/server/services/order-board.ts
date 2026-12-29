import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ARABIC_TRANSLATE_FROM, ARABIC_TRANSLATE_TO, arabicWords } from "@/lib/arabic-search";
import { slotInstant, SLOT_MINUTES } from "@/lib/doctor-slots";
import { TIMELINE_STEPS, ladderOf } from "@/lib/order-ladder";
import { PROVIDER_SLOT, type ProviderRole } from "@/lib/order-slots";
import { presenceOf } from "./order-dispatch";
import { toLadder } from "./orders";

/**
 * What the call centre's screens show about an order beyond its own columns:
 * who owns it, who holds it, who refused it and why, whether its visit is over.
 */

/** A number typed as it is dialled: «0780…», «+964 780…» and «780…» are one phone. */
const digitsOf = (word: string) => (/^\d{4,}$/.test(word) ? word.replace(/^(00964|964|0)(?=\d{3,})/, "") : word);

/** «WR-0103», with or without the letters' case, the dash or the #. */
const ORDER_NUMBER = /^#?\s*wr[-\s]?(\d+)$/i;

/**
 * Ids of the orders `q` describes — number, patient, phone, governorate, area —
 * or null when it holds no word. Folded on both sides like every other search.
 */
export async function searchOrderIds(q: string | undefined): Promise<string[] | null> {
  const number = q ? ORDER_NUMBER.exec(q.trim()) : null;
  if (number) {
    // Only the number: as two loose words, «0003» also matched every phone
    // holding those digits.
    const rows = await prisma.order.findMany({
      where: { orderNumber: { endsWith: `-${number[1].padStart(4, "0")}` }, deletedAt: null },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }
  const words = arabicWords(q).map(digitsOf);
  if (words.length === 0) return null;
  const haystack = Prisma.sql`translate(lower(concat_ws(' ', o."orderNumber", o."patientName", o."patientPhone", g.name, o.area)), ${ARABIC_TRANSLATE_FROM}::text, ${ARABIC_TRANSLATE_TO}::text)`;
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT o.id FROM "Order" o LEFT JOIN "Governorate" g ON g.id = o."governorateId"
    WHERE o."deletedAt" IS NULL AND ${Prisma.join(
      words.map((w) => Prisma.sql`strpos(${haystack}, ${w}::text) > 0`),
      " AND "
    )}`;
  return rows.map((r) => r.id);
}

/** Closed since then: completed by its own last step, or cancelled. */
export const closedSince = (since: Date): Prisma.OrderWhereInput => ({
  OR: [
    // By the completion itself: `updatedAt` counted an old order as «today»
    // whenever anything on it was touched.
    { status: "COMPLETED", timeline: { some: { step: 11, completedAt: { gte: since } } } },
    { status: "CANCELLED", updatedAt: { gte: since } },
  ],
});

/** A nurse or a driver was sent for it — not merely accepted. */
export const OUT_IN_THE_FIELD = {
  status: { in: ["ASSIGNED", "IN_TRANSIT", "ARRIVED", "IN_PROGRESS"] },
  OR: [{ assignedNurseId: { not: null } }, { assignedDriverId: { not: null } }],
} satisfies Prisma.OrderWhereInput;

/** Accounts by name, phone or email — the phone however it is typed. */
export async function searchUserIds(q: string | undefined): Promise<string[] | null> {
  const words = arabicWords(q).map(digitsOf);
  if (words.length === 0) return null;
  const haystack = Prisma.sql`translate(lower(concat_ws(' ', u.name, u.phone, u.email)), ${ARABIC_TRANSLATE_FROM}::text, ${ARABIC_TRANSLATE_TO}::text)`;
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT u.id FROM "User" u
    WHERE u."deletedAt" IS NULL AND ${Prisma.join(
      words.map((w) => Prisma.sql`strpos(${haystack}, ${w}::text) > 0`),
      " AND "
    )} LIMIT 200`;
  return rows.map((r) => r.id);
}

const PARTY = { select: { id: true, name: true, phone: true } } as const;

/** The six providers and the visit, on every order the call centre reads. */
export const BOARD_INCLUDE = {
  governorate: { select: { id: true, name: true } },
  timeline: { orderBy: { step: "asc" } },
  assignedDoctor: PARTY,
  assignedLab: PARTY,
  assignedPharmacy: PARTY,
  assignedRadiology: PARTY,
  assignedNurse: PARTY,
  assignedDriver: PARTY,
  appointment: { select: { id: true, date: true, time: true, status: true, type: true } },
} satisfies Prisma.OrderInclude;

export type BoardOrder = Prisma.OrderGetPayload<{ include: typeof BOARD_INCLUDE }>;

/**
 * Is the consultation behind it? «closed» — the doctor marked it completed;
 * «missed» — marked that the patient did not come; «passed» — only its time is
 * gone, which does not prove anyone came.
 */
export function visitState(
  o: { status: string; appointment: BoardOrder["appointment"] },
  now = Date.now()
): "closed" | "missed" | "passed" | null {
  const a = o.appointment;
  if (!a || o.status === "COMPLETED" || o.status === "CANCELLED") return null;
  if (a.status === "completed") return "closed";
  if (a.status === "no_show") return "missed";
  if (a.status !== "scheduled") return null;
  const at = slotInstant(a.date, a.time);
  return at && at.getTime() + SLOT_MINUTES * 60_000 < now ? "passed" : null;
}

export async function describeOrders<T extends BoardOrder>(orders: T[]) {
  const ids = orders.map((o) => o.id);
  const ownerIds = [...new Set(orders.map((o) => o.operationsEmployeeId).filter((x): x is string => Boolean(x)))];
  const held = orders.filter((o) => o.status === "DELAYED").map((o) => o.id);

  // A section refuses the doctor's request, not the order it opened.
  const papers = ids.length
    ? await prisma.prescription.findMany({ where: { orderId: { in: ids }, deletedAt: null }, select: { id: true, orderId: true } })
    : [];
  const orderOf = new Map(papers.map((p) => [p.id, p.orderId]));

  const [owners, refusals, holds] = await Promise.all([
    ownerIds.length
      ? prisma.user.findMany({
          where: { id: { in: ownerIds } },
          select: {
            id: true,
            name: true,
            isActive: true,
            lastSeenAt: true,
            employeeStatus: { select: { availability: true } },
          },
        })
      : [],
    ids.length
      ? prisma.incomingWork.findMany({
          where: {
            rejectedAt: { not: null },
            OR: [
              { sourceType: "order", sourceId: { in: ids } },
              { sourceType: "prescription", sourceId: { in: papers.map((p) => p.id) } },
            ],
          },
          orderBy: { rejectedAt: "desc" },
          select: { sourceId: true, rejectReason: true, rejectedAt: true, partner: { select: { name: true, type: true } } },
        })
      : [],
    held.length
      ? prisma.activityLog.findMany({
          where: { entityType: "order", entityId: { in: held }, details: { path: ["kind"], equals: "hold" } },
          orderBy: { createdAt: "desc" },
          select: { entityId: true, details: true, createdAt: true },
        })
      : [],
  ]);
  const ownerById = new Map(owners.map((u) => [u.id, u]));

  return orders.map((o) => {
    const owner = o.operationsEmployeeId ? ownerById.get(o.operationsEmployeeId) : undefined;
    // Only while his place is still empty: once another holds it, the refusal
    // is history, kept on the provider's own record.
    const refusal = refusals.find(
      (r) => (orderOf.get(r.sourceId) ?? r.sourceId) === o.id && o[PROVIDER_SLOT[r.partner.type as ProviderRole]] === null
    );
    const hold = holds.find((h) => h.entityId === o.id);
    return {
      ...o,
      owner: owner ? { id: owner.id, name: owner.name, presence: presenceOf(owner) } : null,
      refusal:
        refusal && o.status !== "COMPLETED" && o.status !== "CANCELLED"
          ? { by: refusal.partner.name, reason: refusal.rejectReason, at: refusal.rejectedAt }
          : null,
      hold: hold ? { reason: (hold.details as { reason?: string } | null)?.reason ?? null, at: hold.createdAt } : null,
      visit: visitState(o),
    };
  });
}

/**
 * One order in full, as «فتح التفاصيل» shows it: who recorded each step, what
 * was said on the calls, why it was held or stopped, and what may be done next.
 */
export async function orderDetail(id: string) {
  const row = await prisma.order.findFirst({
    where: { id, deletedAt: null },
    include: {
      ...BOARD_INCLUDE,
      labSamples: { where: { deletedAt: null }, select: { status: true } },
      radiologyRequests: { where: { deletedAt: null }, select: { status: true } },
      callLogs: {
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, receiverType: true, duration: true, notes: true, createdAt: true, caller: { select: { name: true } } },
      },
    },
  });
  if (!row) return null;
  const { labSamples, radiologyRequests, ...order } = row;
  const ladder = ladderOf(toLadder({ ...order, labSamples, radiologyRequests }));

  const stepIds = [...new Set(order.timeline.map((t) => t.completedBy).filter((x): x is string => Boolean(x)))];
  const [[described], people, log, destination] = await Promise.all([
    describeOrders([order]),
    stepIds.length ? prisma.user.findMany({ where: { id: { in: stepIds } }, select: { id: true, name: true } }) : [],
    prisma.activityLog.findMany({
      where: { entityType: { in: ["order", "Order"] }, entityId: id },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: { id: true, action: true, details: true, createdAt: true, user: { select: { name: true } } },
    }),
    order.destinationGovernorateId
      ? prisma.governorate.findUnique({ where: { id: order.destinationGovernorateId }, select: { name: true } })
      : null,
  ]);
  const nameOf = new Map(people.map((u) => [u.id, u.name]));

  return {
    ...described,
    destinationGovernorate: destination?.name ?? null,
    steps: TIMELINE_STEPS.map((s) => {
      const t = ladder.done.has(s.step) ? order.timeline.find((x) => x.step === s.step) : undefined;
      return {
        step: s.step,
        code: s.code,
        title: t?.title ?? s.title,
        completed: Boolean(t?.completedAt),
        completedAt: t?.completedAt ?? null,
        completedBy: t?.completedBy ? (nameOf.get(t.completedBy) ?? null) : null,
        description: t?.description ?? null,
        /** False for a rung this kind of order does not have. */
        applies: Boolean(t) || !ladder.skipped.has(s.step) || (s.step === 9 && ladder.resultMissing),
      };
    }),
    next: ladder.next,
    optional: ladder.optional,
    resultMissing: ladder.resultMissing,
    readyToComplete: ladder.readyToComplete,
    log: log.map((l) => {
      const d = (l.details ?? {}) as { reason?: string; note?: string; confirmedDespite?: string[] };
      return {
        id: l.id,
        action: l.action === "CASH_COLLECTED" ? "سجّل المنفّذ استلام المبلغ النقدي" : l.action,
        by: l.user.name,
        at: l.createdAt,
        reason: d.reason ?? null,
        note: d.note ?? null,
        despite: d.confirmedDespite ?? [],
      };
    }),
  };
}
