import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * The nurse's and driver's work — owner's answers #33–#40, through the real
 * handlers, on orders this file creates and removes.
 *
 * The money test uses a driver holding a live TAXI contract, so «مكتمل» runs a
 * real settlement: the cash becomes a debt, the driver's share lands in their
 * wallet, and #39's wallet figure counts what they owe.
 */

type Who = { userId: string; partnerId: string; token: string };

const orderIds: string[] = [];
const started = new Date();
let driver: Who | null = null;
let nurse: Who | null = null;
let otherNurse: Who | null = null;
let ops: string | null = null;

async function who(where: object): Promise<Who | null> {
  const u = await prisma.user.findFirst({
    where: { deletedAt: null, isActive: true, ...where } as never,
    select: { id: true, role: true, partner: { select: { id: true } } },
  });
  if (!u?.partner) return null;
  return {
    userId: u.id,
    partnerId: u.partner.id,
    token: await signAccessToken({ sub: u.id, role: u.role, partnerId: u.partner.id, doctorProfileId: null }),
  };
}

function req(url: string, bearer: string, method = "GET", body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function list(token: string, tab: "incoming" | "current" | "done") {
  const { GET } = await import("@/app/api/field-work/route");
  const res = await GET(req(`/api/field-work?tab=${tab}`, token), {} as never);
  expect(res.status).toBe(200);
  return (await res.json()).data as {
    id: string;
    patientPhone: string | null;
    amount: number | null;
    destination: string | null;
    tripType: string | null;
    arrivedAt: string | null;
    next: { code: string } | null;
  }[];
}

async function act(token: string, id: string, body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/field-work/[id]/route");
  return POST(req(`/api/field-work/${id}`, token, "POST", body), { params: Promise.resolve({ id }) } as never);
}

/** A dispatched order — steps 1–3 done, as the call centre leaves it. */
async function dispatched(slot: "assignedNurseId" | "assignedDriverId", partnerId: string, extra: Record<string, unknown> = {}) {
  const o = await prisma.order.create({
    data: {
      orderNumber: `TEST-FW-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      patientId: "test-patient",
      patientName: "اختبار الميدان",
      patientPhone: "9647700000002",
      serviceType: slot === "assignedDriverId" ? "TAXI" : "NURSING",
      status: "ASSIGNED",
      source: "DIRECT",
      area: "الكرادة",
      address: "قرب الجامعة",
      totalAmount: 30000,
      paymentMethod: "CASH",
      paymentStatus: "PENDING",
      [slot]: partnerId,
      timeline: {
        create: [
          { step: 1, title: "تم إنشاء الطلب", completedAt: new Date() },
          { step: 2, title: "تم قبول الطلب", completedAt: new Date() },
          { step: 3, title: "تم تعيين منفذ الخدمة", completedAt: new Date() },
        ],
      },
      ...extra,
    } as never,
  });
  orderIds.push(o.id);
  return o;
}

beforeAll(async () => {
  const rule = await prisma.commissionRule.findFirst({
    where: {
      serviceType: "TAXI",
      effectiveTo: null,
      contract: { isActive: true, partner: { deletedAt: null, type: "DRIVER", user: { isActive: true } } },
    },
    select: { contract: { select: { partner: { select: { userId: true } } } } },
  });
  if (rule) driver = await who({ id: rule.contract.partner.userId });
  nurse = await who({ role: "NURSE", partner: { isNot: null } });
  otherNurse = nurse ? await who({ role: "NURSE", partner: { is: { id: { not: nurse.partnerId } } } }) : null;
  const o = await prisma.user.findFirst({ where: { role: "OPERATIONS", isActive: true, deletedAt: null } });
  ops = o
    ? await signAccessToken({ sub: o.id, role: "OPERATIONS", partnerId: null, doctorProfileId: null })
    : null;
});

afterAll(async () => {
  const touched = await prisma.transaction.findMany({
    where: { orderId: { in: orderIds } },
    select: { walletId: true },
    distinct: ["walletId"],
  });
  await prisma.debt.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.incomingWork.deleteMany({ where: { sourceId: { in: orderIds } } });
  await prisma.transaction.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.orderSettlement.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.activityLog.deleteMany({ where: { entityId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  // Settlement moved real wallet balances — rebuilt from the remaining ledger,
  // as order-lifecycle.test.ts does, so a run leaves no money behind.
  for (const { walletId } of touched) {
    const [credits, debits] = await Promise.all([
      prisma.transaction.aggregate({ where: { walletId, type: "CREDIT" }, _sum: { amount: true } }),
      prisma.transaction.aggregate({ where: { walletId, type: "DEBIT" }, _sum: { amount: true } }),
    ]);
    await prisma.wallet.update({
      where: { id: walletId },
      data: {
        balance: new Prisma.Decimal(credits._sum.amount ?? 0).minus(new Prisma.Decimal(debits._sum.amount ?? 0)),
        totalEarnings: new Prisma.Decimal(credits._sum.amount ?? 0),
      },
    });
  }
  void started;
});

describe("the notice and its two buttons (#33, #35)", () => {
  it("arrives as a notice — no phone yet — and is not on the ladder until «موافق»", async () => {
    if (!nurse) return console.warn("SKIP: no NURSE partner");
    const o = await dispatched("assignedNurseId", nurse.partnerId);
    const notice = (await list(nurse.token, "incoming")).find((r) => r.id === o.id);
    expect(notice).toBeDefined();
    expect(notice!.amount).toBe(30000);
    expect(notice!.patientPhone).toBeNull();
    expect((await list(nurse.token, "current")).some((r) => r.id === o.id)).toBe(false);
    // No moving off before saying yes.
    expect((await act(nurse.token, o.id, { action: "advance", step: "IN_TRANSIT" })).status).toBe(409);
  });

  it("«غير موافق» needs the owner's quick reason and sends the order back to the call centre", async () => {
    if (!nurse) return console.warn("SKIP: no NURSE partner");
    const o = await dispatched("assignedNurseId", nurse.partnerId);
    expect((await act(nurse.token, o.id, { action: "decline" })).status).toBe(400);
    expect((await act(nurse.token, o.id, { action: "decline", reason: "busy" })).status).toBe(200);

    const after = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(after.assignedNurseId).toBeNull();
    expect(after.status).toBe("ACCEPTED");
    // #35 — kept on the provider's record for the admin.
    const record = await prisma.incomingWork.findFirst({ where: { sourceId: o.id, partnerId: nurse.partnerId } });
    expect(record?.rejectReason).toBe("مشغول");
  });

  it("is invisible and untouchable to another nurse", async () => {
    if (!nurse || !otherNurse) return console.warn("SKIP: needs two nurses");
    const o = await dispatched("assignedNurseId", nurse.partnerId);
    expect((await list(otherNurse.token, "incoming")).some((r) => r.id === o.id)).toBe(false);
    expect((await act(otherNurse.token, o.id, { action: "accept" })).status).toBe(404);
  });

  it("closes the old advance door to a nurse", async () => {
    if (!nurse) return console.warn("SKIP: no NURSE partner");
    const o = await dispatched("assignedNurseId", nurse.partnerId);
    const { POST } = await import("@/app/api/orders/[id]/advance/route");
    const res = await POST(req(`/api/orders/${o.id}/advance`, nurse.token, "POST", { step: "CONTACTED" }), {
      params: Promise.resolve({ id: o.id }),
    } as never);
    expect(res.status).toBe(403);
  });
});

describe("the owner's five stages and the cash (#37, #38, #39)", () => {
  it("runs مقبول ← في الطريق ← وصلت ← قيد التنفيذ ← مكتمل, and the cash becomes a debt", async () => {
    if (!driver) return console.warn("SKIP: no DRIVER with a live TAXI contract");
    const o = await dispatched("assignedDriverId", driver.partnerId);

    expect((await act(driver.token, o.id, { action: "accept" })).status).toBe(200);
    expect((await list(driver.token, "current")).find((r) => r.id === o.id)?.next?.code).toBe("IN_TRANSIT");
    // No «تم التواصل» on this ladder — في الطريق straight after موافق.
    expect((await act(driver.token, o.id, { action: "advance", step: "IN_TRANSIT" })).status).toBe(200);
    expect((await act(driver.token, o.id, { action: "advance", step: "ARRIVED" })).status).toBe(200);
    // #34 — «وصلت» stamps the arrival time.
    expect((await list(driver.token, "current")).find((r) => r.id === o.id)?.arrivedAt).not.toBeNull();
    // Too early to finish.
    expect((await act(driver.token, o.id, { action: "complete", cashReceived: true })).status).toBe(409);
    expect((await act(driver.token, o.id, { action: "advance", step: "STARTED" })).status).toBe(200);

    // A cash order will not complete without the confirmation.
    expect((await act(driver.token, o.id, { action: "complete" })).status).toBe(422);
    const res = await act(driver.token, o.id, { action: "complete", cashReceived: true, note: "تمت الرحلة" });
    expect(res.status).toBe(200);
    const result = (await res.json()).data;
    expect(result.cashCollected).toBe(true);
    expect(result.settled).toBe(true);

    const after = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, include: { timeline: true } });
    expect(after.status).toBe("COMPLETED");
    expect(after.paymentStatus).toBe("PAID");
    expect(after.cashCollectedById).toBe(driver.userId);
    // The steps this ladder never takes are left EMPTY — never stamped.
    const steps = after.timeline.map((t) => t.step);
    for (const absent of [4, 8, 9, 10]) expect(steps).not.toContain(absent);

    // The whole amount is in the driver's hand: a debt for all of it, due in 7 days.
    const debt = await prisma.debt.findFirstOrThrow({ where: { orderId: o.id } });
    expect(debt.partnerId).toBe(driver.partnerId);
    expect(Number(debt.amount)).toBe(30000);
    const days = (debt.dueDate.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);

    // Settlement credited the driver's own share like anyone's.
    expect(await prisma.transaction.count({ where: { orderId: o.id } })).toBeGreaterThan(0);

    // #39 — the wallet shows what they owe from cash.
    const { GET } = await import("@/app/api/dashboard/earnings/route");
    const earnings = (await (await GET(req("/api/dashboard/earnings", driver.token), {} as never)).json()).data;
    expect(earnings.owedToApp).toBeGreaterThanOrEqual(30000);

    // #36 — gone from the running list, kept in «done».
    expect((await list(driver.token, "current")).some((r) => r.id === o.id)).toBe(false);
    expect((await list(driver.token, "done")).some((r) => r.id === o.id)).toBe(true);
  });

  it("asks nothing about cash on an order already paid from the wallet", async () => {
    if (!driver) return console.warn("SKIP: no DRIVER with a live TAXI contract");
    const o = await dispatched("assignedDriverId", driver.partnerId, { paymentStatus: "PAID", paymentMethod: "WALLET" });
    await act(driver.token, o.id, { action: "accept" });
    for (const step of ["IN_TRANSIT", "ARRIVED", "STARTED"]) await act(driver.token, o.id, { action: "advance", step });
    const res = await act(driver.token, o.id, { action: "complete" });
    expect(res.status).toBe(200);
    expect((await res.json()).data.cashCollected).toBe(false);
    expect(await prisma.debt.count({ where: { orderId: o.id } })).toBe(0);
  });
});

describe("a trip's destination (#33, #40)", () => {
  it("is written as text — governorate, area, landmark — and corrected by the call centre", async () => {
    if (!driver || !ops) return console.warn("SKIP: fixtures missing");
    const gov = await prisma.governorate.findFirst({ select: { id: true, name: true } });
    if (!gov) return console.warn("SKIP: no governorate");
    const o = await dispatched("assignedDriverId", driver.partnerId);

    const { PATCH } = await import("@/app/api/orders/[id]/route");
    const bad = await PATCH(
      req(`/api/orders/${o.id}`, ops, "PATCH", { destinationGovernorateId: "nope" }),
      { params: Promise.resolve({ id: o.id }) } as never
    );
    expect(bad.status).toBe(422);
    const good = await PATCH(
      req(`/api/orders/${o.id}`, ops, "PATCH", {
        destinationGovernorateId: gov.id,
        destinationArea: "الجادرية",
        destinationLandmark: "مستشفى ابن سينا",
        tripType: "ROUND_TRIP",
      }),
      { params: Promise.resolve({ id: o.id }) } as never
    );
    expect(good.status).toBe(200);

    const notice = (await list(driver.token, "incoming")).find((r) => r.id === o.id)!;
    expect(notice.destination).toBe(`${gov.name} · الجادرية · مستشفى ابن سينا`);
    expect(notice.tripType).toBe("ذهاب وإياب");
  });
});
