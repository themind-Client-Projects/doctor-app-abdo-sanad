import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { invoiceState, movementText } from "@/lib/ledger";
import { OrderError, completeOrder } from "@/server/services/orders";
import { settleDebt } from "@/server/services/partner-wallet";

/**
 * The owner's money screens (audit of 2026-12-21), through the real handlers.
 *
 * Every row hangs off a provider and a patient made here and removed at the
 * end, so no real account is touched.
 */

const tag = `owner-money-${Date.now()}`;
let admin: { id: string; token: string };
let provider: { userId: string; partnerId: string; token: string };
let patientId: string;
const extraIds = { campaigns: [] as string[], plans: [] as string[], orders: [] as string[] };

type Handler = (req: NextRequest, ctx: never) => Promise<Response>;
async function call(handler: Handler, method: string, params: Record<string, string>, body?: unknown, token = admin.token, query = "") {
  const res = await handler(
    new NextRequest(`http://localhost/api/x${query}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve(params) } as never
  );
  return { status: res.status, body: await res.json() };
}
const transfer = async (body: unknown) => {
  const { POST } = await import("@/app/api/wallets/[partnerId]/transfers/route");
  return call(POST as Handler, "POST", { partnerId: provider.partnerId }, body);
};
const wallet = () => prisma.wallet.findUnique({ where: { partnerId: provider.partnerId } });
const balance = async () => Number((await wallet())?.balance ?? 0);
const logged = (entityId: string) =>
  prisma.activityLog.findMany({ where: { entityId, userId: admin.id }, orderBy: { createdAt: "asc" } });

beforeAll(async () => {
  const a = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag}-a@test.local`, role: "SUPER_ADMIN" } });
  const u = await prisma.user.create({ data: { name: `${tag} nurse`, email: `${tag}-n@test.local`, role: "NURSE" } });
  const p = await prisma.partner.create({
    data: { userId: u.id, type: "NURSE", name: `${tag} ممرض`, phone: "07700000000", status: "ACTIVE" },
  });
  const patient = await prisma.user.create({ data: { name: `${tag} مريض`, email: `${tag}-p@test.local`, role: "PATIENT" } });
  patientId = patient.id;
  const sign = (sub: string, role: "SUPER_ADMIN" | "NURSE", partnerId: string | null) =>
    signAccessToken({ sub, role, partnerId, doctorProfileId: null });
  admin = { id: a.id, token: await sign(a.id, "SUPER_ADMIN", null) };
  provider = { userId: u.id, partnerId: p.id, token: await sign(u.id, "NURSE", p.id) };
});

afterAll(async () => {
  const ids = [admin?.id, provider?.userId, patientId].filter(Boolean);
  await prisma.orderSettlement.deleteMany({ where: { orderId: { in: extraIds.orders } } });
  await prisma.transaction.deleteMany({ where: { wallet: { partnerId: provider?.partnerId ?? "" } } });
  await prisma.debt.deleteMany({ where: { partnerId: provider?.partnerId ?? "" } });
  await prisma.invoice.deleteMany({ where: { partnerId: provider?.partnerId ?? "" } });
  await prisma.orderTimeline.deleteMany({ where: { orderId: { in: extraIds.orders } } });
  await prisma.patientTransaction.deleteMany({ where: { wallet: { userId: patientId } } });
  await prisma.order.deleteMany({ where: { id: { in: extraIds.orders } } });
  await prisma.membership.deleteMany({ where: { userId: patientId } });
  await prisma.healthPlan.deleteMany({ where: { id: { in: extraIds.plans } } });
  await prisma.campaign.deleteMany({ where: { id: { in: extraIds.campaigns } } });
  await prisma.wallet.deleteMany({ where: { partnerId: provider?.partnerId ?? "" } });
  await prisma.partner.deleteMany({ where: { id: provider?.partnerId ?? "" } });
  await prisma.activityLog.deleteMany({ where: { userId: { in: ids } } });
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
  await prisma.patientWallet.deleteMany({ where: { userId: patientId } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
});

describe("a partner's account", () => {
  it("a first debt opens the account, and the owner's list shows it", async () => {
    expect(await wallet()).toBeNull();
    const { POST } = await import("@/app/api/wallets/[partnerId]/debts/route");
    const r = await call(POST as Handler, "POST", { partnerId: provider.partnerId }, {
      amount: 5000, reason: "سلفة", dueDate: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(r.status).toBe(201);
    expect(await wallet()).not.toBeNull();

    const { GET } = await import("@/app/api/wallets/route");
    const list = await call(GET as Handler, "GET", {}, undefined, admin.token, `?q=${encodeURIComponent(tag)}`);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].openDebts).toBe(5000);

    // …and the provider sees it too: it was recorded by hand, not from cash.
    const { GET: earnings } = await import("@/app/api/dashboard/earnings/route");
    const mine = (await call(earnings as Handler, "GET", {}, undefined, provider.token)).body.data;
    expect(mine.owedOther).toBe(5000);
    expect(mine.owedToApp).toBe(0);
    expect(mine.debts[0]).toMatchObject({ reason: "سلفة", fromCash: false, state: "pending" });
  });

  it("a debt recorded by mistake is cancelled with a reason, once, and is not a payment", async () => {
    const debt = await prisma.debt.findFirstOrThrow({ where: { partnerId: provider.partnerId } });
    const { PATCH } = await import("@/app/api/wallets/[partnerId]/debts/[debtId]/route");
    const act = (body: unknown) =>
      call(PATCH as Handler, "PATCH", { partnerId: provider.partnerId, debtId: debt.id }, body);
    expect((await act({ status: "cancelled" })).status).toBe(400);
    expect((await act({ status: "cancelled", reason: "سُجّل خطأً" })).body.data.state).toBe("cancelled");
    expect((await act({ status: "paid" })).status).toBe(422);
    const log = await logged(debt.id);
    expect(log.at(-1)?.details).toMatchObject({ reason: "سُجّل خطأً" });
  });

  it("the same form sent twice pays once — one after the other, and both at once", async () => {
    await transfer({ type: "CREDIT", amount: 100_000 });
    const key = randomUUID();
    const pay = { type: "DEBIT", amount: 60_000, key };
    const first = await transfer(pay);
    const again = await transfer(pay);
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body.data.transaction.id).toBe(first.body.data.transaction.id);
    expect(await balance()).toBe(40_000);
    // The same key for a different sum is a mistake, not a retry.
    expect((await transfer({ ...pay, amount: 1000 })).status).toBe(409);

    // The whole balance, twice at the same moment: the second must be told it
    // is done, not that the balance is short.
    const both = randomUUID();
    const r = await Promise.all([1, 2].map(() => transfer({ type: "DEBIT", amount: 40_000, key: both })));
    expect(r.map((x) => x.status).sort()).toEqual([200, 201]);
    expect(await balance()).toBe(0);
  });

  it("payouts at once cannot together dip into what is owed", async () => {
    await transfer({ type: "CREDIT", amount: 100_000 });
    const debt = await prisma.debt.create({
      data: { partnerId: provider.partnerId, amount: 20_000, reason: "تحصيل", dueDate: new Date(Date.now() + 86_400_000) },
    });
    const r = await Promise.all([50_000, 40_000].map((amount) => transfer({ type: "DEBIT", amount })));
    expect(r.map((x) => x.status).sort()).toEqual([201, 422]);
    // The refusal is a sentence, with nothing beside it for the toast to prefer.
    const refused = r.find((x) => x.status === 422)!;
    expect(refused.body.error).toMatch(/مستحقة|رصيد الشريك/);
    expect(refused.body.details).toBeUndefined();
    expect(await balance()).toBeGreaterThanOrEqual(20_000);
    await settleDebt({ debtId: debt.id, partnerId: provider.partnerId, fromWallet: true, adminId: admin.id });
  });

  it("«المحوَّل» counts payouts only, and the ledger's totals are the whole filter's", async () => {
    const { GET } = await import("@/app/api/wallets/[partnerId]/route");
    const { figures } = (await call(GET as Handler, "GET", { partnerId: provider.partnerId })).body.data;
    const payouts = await prisma.transaction.aggregate({
      where: { wallet: { partnerId: provider.partnerId }, kind: "PAYOUT" }, _sum: { amount: true },
    });
    const debits = await prisma.transaction.aggregate({
      where: { wallet: { partnerId: provider.partnerId }, type: "DEBIT" }, _sum: { amount: true },
    });
    expect(figures.paidOut).toBe(Number(payouts._sum.amount));
    expect(figures.paidOut).toBeLessThan(Number(debits._sum.amount));

    const { GET: ledger } = await import("@/app/api/transactions/route");
    const page = await call(ledger as Handler, "GET", {}, undefined, admin.token, `?partnerId=${provider.partnerId}&limit=1`);
    expect(page.body.data).toHaveLength(1);
    expect(page.body.meta.summary.debit).toBe(Number(debits._sum.amount));
    expect(page.body.meta.summary.count).toBeGreaterThan(1);
    const debtOnly = await call(ledger as Handler, "GET", {}, undefined, admin.token, `?partnerId=${provider.partnerId}&kind=DEBT`);
    expect(debtOnly.body.data).toHaveLength(1);
  });

  it("a zero transfer is refused", async () => {
    expect((await transfer({ type: "CREDIT", amount: 0 })).status).toBe(400);
  });
});

describe("invoices", () => {
  const create = async (body: Record<string, unknown> = {}) => {
    const { POST } = await import("@/app/api/invoices/route");
    return call(POST as Handler, "POST", {}, {
      partnerId: provider.partnerId, amount: 10_000, reason: "رسوم إعلان",
      dueDate: new Date(Date.now() + 86_400_000).toISOString(), ...body,
    });
  };
  const patch = async (id: string, body: unknown) => {
    const { PATCH } = await import("@/app/api/invoices/[id]/route");
    return call(PATCH as Handler, "PATCH", { id }, body);
  };
  const del = async (id: string) => {
    const { DELETE } = await import("@/app/api/invoices/[id]/route");
    return call(DELETE as Handler, "DELETE", { id });
  };

  it("has a number and a reason, and reaches the partner", async () => {
    expect((await create({ reason: "" })).status).toBe(400);
    const { body } = await create();
    expect(body.data.number).toMatch(/^F-\d{4,}$/);
    const { GET } = await import("@/app/api/dashboard/earnings/route");
    const mine = (await call(GET as Handler, "GET", {}, undefined, provider.token)).body.data;
    expect(mine.invoices[0]).toMatchObject({ number: body.data.number, reason: "رسوم إعلان", state: "pending" });
    const notice = await prisma.notification.findFirst({ where: { userId: provider.userId, type: "invoice" } });
    expect(notice?.title).toContain(body.data.number);
  });

  it("paid, it can only be cancelled: not rewritten, not reopened, not deleted by way of «ملغاة»", async () => {
    const id = (await create()).body.data.id as string;
    expect((await patch(id, { amount: 12_000 })).status).toBe(200);
    const paid = (await patch(id, { status: "paid" })).body.data;
    expect(paid.paidAt).not.toBeNull();
    expect((await patch(id, { amount: 1 })).status).toBe(422);
    expect((await patch(id, { status: "paid" })).status).toBe(422);
    expect((await patch(id, { status: "pending" })).status).toBe(400);
    expect((await del(id)).status).toBe(422);
    expect((await patch(id, { status: "cancelled" })).body.data.paidAt).toBe(paid.paidAt);
    expect((await del(id)).status).toBe(422);
    expect((await logged(id)).map((l) => l.action)).toEqual([
      "إصدار فاتورة", "تعديل فاتورة", "تسجيل دفع فاتورة", "إلغاء فاتورة",
    ]);
  });

  it("created as paid it carries the day it was paid; unpaid it can be deleted", async () => {
    expect((await create({ status: "paid" })).body.data.paidAt).not.toBeNull();
    const id = (await create()).body.data.id as string;
    expect((await del(id)).status).toBe(200);
    expect((await logged(id)).at(-1)?.action).toBe("حذف فاتورة");
  });

  it("is late by its date, whatever the column says", () => {
    const now = new Date("2026-12-21T12:00:00Z");
    expect(invoiceState({ status: "pending", dueDate: new Date("2026-12-21T20:59:59Z") }, now)).toBe("pending");
    expect(invoiceState({ status: "overdue", dueDate: new Date("2026-12-22T00:00:00Z") }, now)).toBe("pending");
    expect(invoiceState({ status: "pending", dueDate: new Date("2026-12-20T00:00:00Z") }, now)).toBe("overdue");
  });
});

describe("an order completed but never marked collected", () => {
  it("«تسجيل التحصيل» records the cash as owed by the provider, once", async () => {
    const order = await prisma.order.create({
      data: {
        orderNumber: `${tag}-1`, patientId, patientName: tag, patientPhone: "9647700000000",
        serviceType: "NURSING", status: "COMPLETED", source: "DIRECT", assignedNurseId: provider.partnerId,
        subtotal: 25_000, totalAmount: 25_000, paymentStatus: "PENDING",
      },
    });
    extraIds.orders.push(order.id);
    await expect(completeOrder({ orderId: order.id, actorId: admin.id })).rejects.toMatchObject({ code: "CASH_UNCONFIRMED" });
    // No contract on this provider, so the split is refused and reported — and
    // the cash is recorded all the same.
    const r = await completeOrder({ orderId: order.id, actorId: admin.id, cashReceived: true });
    expect(r.order.paymentStatus).toBe("PAID");
    expect(r.settlementError).not.toBeNull();
    await expect(completeOrder({ orderId: order.id, actorId: admin.id, cashReceived: true })).rejects.toBeInstanceOf(OrderError);
    const debts = await prisma.debt.findMany({ where: { orderId: order.id } });
    expect(debts.map((d) => Number(d.amount))).toEqual([25_000]);
  });
});

describe("the owner moving a patient's money", () => {
  const adjust = async (body: unknown, id = patientId) => {
    const { POST } = await import("@/app/api/patients/[id]/wallet/route");
    return call(POST as Handler, "POST", { id }, body);
  };
  const held = async () => Number((await prisma.patientWallet.findUnique({ where: { userId: patientId } }))?.balance ?? 0);

  it("counts a repeated top-up once, and tells the patient of a deduction", async () => {
    const body = { direction: "CREDIT", amount: 30_000, key: randomUUID() };
    await Promise.all([adjust(body), adjust(body)]);
    await adjust(body);
    expect(await held()).toBe(30_000);
    expect(await prisma.activityLog.count({ where: { entityId: patientId, userId: admin.id } })).toBe(1);

    expect((await adjust({ direction: "DEBIT", amount: 30_001 })).body.error).toContain("الرصيد غير كافٍ");
    expect((await adjust({ direction: "DEBIT", amount: 10_000 })).status).toBe(200);
    expect(await held()).toBe(20_000);
    const notices = await prisma.notification.findMany({ where: { userId: patientId }, select: { title: true } });
    expect(notices.map((n) => n.title).sort()).toEqual(["أُضيف مبلغ إلى محفظتك", "خُصم مبلغ من محفظتك"].sort());
  });

  it("is for patients only", async () => {
    expect((await adjust({ direction: "CREDIT", amount: 1000 }, provider.userId)).status).toBe(422);
  });

  it("membership revenue is what was paid less what was given back", async () => {
    const { GET, POST } = await import("@/app/api/memberships/route");
    const plans = await import("@/app/api/plans/route");
    const plan = (await call(plans.POST as Handler, "POST", {}, {
      code: `T${Date.now()}`, name: `${tag} باقة`, price: 5000, durationDays: 7, discountPercent: 5,
    })).body.data;
    extraIds.plans.push(plan.id);
    const revenue = async () => (await call(GET as Handler, "GET", {})).body.meta.summary.monthRevenue as number;
    const before = await revenue();

    const { purchaseMembership, terminateMembership } = await import("@/server/services/membership");
    const { membership } = await purchaseMembership({ userId: patientId, planId: plan.id });
    expect((await revenue()) - before).toBe(5000);
    // A grant of the package already held extends it and takes no money.
    expect((await call(POST as Handler, "POST", {}, { userId: patientId, planId: plan.id })).status).toBe(200);
    expect((await revenue()) - before).toBe(5000);
    await terminateMembership({ membershipId: membership.id, adminId: admin.id, reason: "اختبار", refundAmount: 2000 });
    expect((await revenue()) - before).toBe(3000);

    // Sold: its code is fixed, the rest is not.
    const one = await import("@/app/api/plans/[id]/route");
    const patch = (body: unknown) => call(one.PATCH as Handler, "PATCH", { id: plan.id }, body);
    expect((await patch({ code: "OTHER_CODE" })).status).toBe(422);
    expect((await patch({ price: 6000 })).status).toBe(200);
    expect((await logged(plan.id)).at(-1)?.details).toMatchObject({ changes: { price: { from: 5000, to: 6000 } } });
  });
});

describe("offers", () => {
  it("refuse more than 100%, nothing off, and an end before the start; a description can be removed", async () => {
    const { POST } = await import("@/app/api/campaigns/route");
    const { PUT } = await import("@/app/api/campaigns/[id]/route");
    const offer = {
      name: `${tag} عرض`, description: "نص", discountType: "PERCENTAGE", discountValue: 20, targetServices: ["LAB_TEST"],
      startDate: "2020-01-01T00:00:00Z", endDate: "2020-01-02T00:00:00Z", partnerId: provider.partnerId,
    };
    const post = (over: object) => call(POST as Handler, "POST", {}, { ...offer, ...over });
    expect((await post({ discountValue: 200 })).status).toBe(400);
    expect((await post({ discountValue: 0 })).status).toBe(400);
    expect((await post({ endDate: "2019-12-31T00:00:00Z" })).status).toBe(400);
    const made = (await post({})).body.data;
    extraIds.campaigns.push(made.id);
    const put = (body: unknown) => call(PUT as Handler, "PUT", { id: made.id }, body);
    expect((await put({ discountType: "FIXED", discountValue: 5000 })).status).toBe(200);
    // Only the type: 5,000 د.ع must not become 5000%.
    expect((await put({ discountType: "PERCENTAGE" })).status).toBe(400);
    expect((await put({ description: null })).body.data.description).toBeNull();
    expect((await logged(made.id)).length).toBe(3);
  });
});

describe("the ledger's wording", () => {
  it("names the party in Arabic, in rows written before it did", () => {
    expect(movementText("تسوية الطلب — PARTNER")).toBe("تسوية الطلب — الشريك");
    expect(movementText("عكس تسوية الطلب — DRIVER")).toBe("عكس تسوية الطلب — السائق");
    expect(movementText("حوالة — IQD")).toBe("حوالة — IQD");
    expect(movementText(null)).toBeNull();
  });
});
