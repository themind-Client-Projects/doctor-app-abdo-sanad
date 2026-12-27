import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * «موافق» belongs to the provider who pressed it (#33), and the home page says
 * what the work and the ledger say.
 *
 * On a nurse, a driver and wallets this file creates, and only those are
 * removed at the end: no seeded account's balance or notices are touched.
 */

type Who = { userId: string; partnerId: string; token: string };
const tag = `t-accept-${Date.now()}`;
const orderIds: string[] = [];
let nurse: Who;
let driver: Who;

async function make(role: "NURSE" | "DRIVER"): Promise<Who> {
  const u = await prisma.user.create({
    data: {
      email: `${tag}-${role}@local.test`,
      name: tag,
      role,
      partner: { create: { type: role, name: tag, phone: "0", status: "ACTIVE", wallet: { create: {} } } },
    },
    select: { id: true, partner: { select: { id: true } } },
  });
  const partnerId = u.partner!.id;
  return {
    userId: u.id,
    partnerId,
    token: await signAccessToken({ sub: u.id, role, partnerId, doctorProfileId: null }),
  };
}

const req = (url: string, bearer: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function act(token: string, id: string, body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/field-work/[id]/route");
  return POST(req(`/api/field-work/${id}`, token, body), { params: Promise.resolve({ id }) } as never);
}

async function list(token: string, tab: "incoming" | "current" | "done") {
  const { GET } = await import("@/app/api/field-work/route");
  return (await (await GET(req(`/api/field-work?tab=${tab}`, token), {} as never)).json()).data as {
    id: string;
    patientPhone: string | null;
  }[];
}

/** An order as the call centre leaves it once dispatched. */
async function dispatched(extra: Record<string, unknown>) {
  const o = await prisma.order.create({
    data: {
      orderNumber: `${tag}-${orderIds.length}`,
      patientId: tag,
      patientName: "اختبار الموافقة",
      patientPhone: "9647700000003",
      serviceType: "NURSING",
      status: "ASSIGNED",
      source: "DIRECT",
      area: "الكرادة",
      address: "قرب الجامعة",
      notes: "الباب الخلفي",
      totalAmount: 30000,
      timeline: { create: [1, 2, 3].map((step) => ({ step, title: `خطوة ${step}`, completedAt: new Date() })) },
      ...extra,
    } as never,
  });
  orderIds.push(o.id);
  return o;
}

beforeAll(async () => {
  nurse = await make("NURSE");
  driver = await make("DRIVER");
});

afterAll(async () => {
  const mine = [nurse, driver].filter(Boolean);
  const partners = { in: mine.map((w) => w.partnerId) };
  const users = { in: mine.map((w) => w.userId) };
  await prisma.incomingWork.deleteMany({ where: { sourceId: { in: orderIds }, partnerId: partners } });
  await prisma.activityLog.deleteMany({ where: { userId: users } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.transaction.deleteMany({ where: { wallet: { partnerId: partners } } });
  await prisma.wallet.deleteMany({ where: { partnerId: partners } });
  await prisma.partner.deleteMany({ where: { id: partners } });
  await prisma.user.deleteMany({ where: { id: users } });
});

describe("one yes per provider, and only their own (#33)", () => {
  it("two presses of «موافق» at once write one acceptance", async () => {
    const o = await dispatched({ assignedNurseId: nurse.partnerId });
    const both = await Promise.all([1, 2].map(() => act(nurse.token, o.id, { action: "accept" })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.incomingWork.count({ where: { sourceId: o.id } })).toBe(1);
  });

  it("«موافق» and «غير موافق» at once leave one answer, and an order that agrees with it", async () => {
    const o = await dispatched({ assignedNurseId: nurse.partnerId });
    const [yes, no] = await Promise.all([
      act(nurse.token, o.id, { action: "accept" }),
      act(nurse.token, o.id, { action: "decline", reason: "busy" }),
    ]);
    expect([yes.status, no.status].filter((s) => s === 200)).toHaveLength(1);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(after.assignedNurseId).toBe(yes.status === 200 ? nurse.partnerId : null);
    expect(await prisma.incomingWork.count({ where: { sourceId: o.id } })).toBe(1);
  });

  it("refuses an answer to an order the call centre has not sent yet", async () => {
    const o = await dispatched({ assignedNurseId: nurse.partnerId, status: "NEW" });
    expect((await act(nurse.token, o.id, { action: "accept" })).status).toBe(409);
    expect((await act(nurse.token, o.id, { action: "decline", reason: "busy" })).status).toBe(409);
  });

  it("the driver setting off is not the yes of the nurse aboard", async () => {
    const o = await dispatched({
      serviceType: "TAXI",
      assignedDriverId: driver.partnerId,
      assignedNurseId: nurse.partnerId,
    });
    expect((await act(driver.token, o.id, { action: "accept" })).status).toBe(200);
    expect((await act(driver.token, o.id, { action: "advance", step: "IN_TRANSIT" })).status).toBe(200);

    // Still a notice to her: no phone, and nothing on the ladder to press.
    const notice = (await list(nurse.token, "incoming")).find((r) => r.id === o.id);
    expect(notice?.patientPhone).toBeNull();
    expect((await list(nurse.token, "current")).some((r) => r.id === o.id)).toBe(false);
    expect((await act(nurse.token, o.id, { action: "advance", step: "ARRIVED" })).status).toBe(409);

    // Saying no leaves the trip on its way, with its driver.
    expect((await act(nurse.token, o.id, { action: "decline", reason: "busy" })).status).toBe(200);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, include: { timeline: true } });
    expect(after).toMatchObject({ status: "IN_TRANSIT", assignedNurseId: null, assignedDriverId: driver.partnerId });
    expect(after.timeline.some((t) => t.step === 5)).toBe(true);
    expect((await list(driver.token, "current")).some((r) => r.id === o.id)).toBe(true);
  });

  it("`/api/orders/[id]` shows the address and keeps the phone and notes back until «موافق»", async () => {
    const o = await dispatched({ assignedNurseId: nurse.partnerId });
    const { GET } = await import("@/app/api/orders/[id]/route");
    const read = async () =>
      (await (await GET(req(`/api/orders/${o.id}`, nurse.token), { params: Promise.resolve({ id: o.id }) } as never)).json())
        .data;
    expect(await read()).toMatchObject({ patientPhone: null, address: "قرب الجامعة", notes: null });
    await act(nurse.token, o.id, { action: "accept" });
    expect(await read()).toMatchObject({ address: "قرب الجامعة", notes: "الباب الخلفي" });
  });
});

describe("the home page says what the work and the ledger say", () => {
  const home = async (token: string) => {
    const { GET } = await import("@/app/api/dashboard/summary/route");
    const { kpis } = (await (await GET(req("/api/dashboard/summary", token), {} as never)).json()).data;
    return Object.fromEntries(kpis.map((k: { key: string; value: number }) => [k.key, k.value])) as Record<string, number>;
  };

  it("counts what was finished today whenever it was ordered, and nothing cancelled or not sent", async () => {
    const before = await home(nurse.token);
    const slot = { assignedNurseId: nurse.partnerId };
    await dispatched({ ...slot, status: "CANCELLED" });
    await dispatched({ ...slot, status: "NEW" });
    const old = await dispatched({ ...slot, status: "COMPLETED", createdAt: new Date(Date.now() - 3 * 86_400_000) });
    await prisma.orderTimeline.create({
      data: { orderId: old.id, step: 11, title: "مكتمل", completedAt: new Date(), completedBy: nurse.userId },
    });
    const running = await dispatched(slot);
    await act(nurse.token, running.id, { action: "accept" });

    const after = await home(nurse.token);
    expect(after.completedTasks - before.completedTasks).toBe(1);
    expect(after.currentTasks - before.currentTasks).toBe(1);
    expect(after.todayTasks - before.todayTasks).toBe(2);
  });

  it("an advance is not an earning, on the card or on المالية", async () => {
    const o = await dispatched({ assignedNurseId: nurse.partnerId });
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { partnerId: nurse.partnerId } });
    await prisma.transaction.createMany({
      data: [
        { walletId: wallet.id, amount: 100_000, type: "CREDIT", kind: "ADJUSTMENT", description: "سلفة" },
        { walletId: wallet.id, orderId: o.id, amount: 21_000, type: "CREDIT", kind: "SETTLEMENT", description: "حصة" },
      ],
    });
    const { GET } = await import("@/app/api/dashboard/earnings/route");
    const earnings = (await (await GET(req("/api/dashboard/earnings", nurse.token), {} as never)).json()).data;
    expect(earnings.today).toBe(21_000);
    expect((await home(nurse.token)).nurseEarnings).toBe(21_000);
  });
});
