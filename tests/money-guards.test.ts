import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { payOrderFromWallet, refundOrderToWallet } from "@/server/services/patient-wallet";
import { OrderError, TIMELINE_STEPS, advanceOrder, completeOrder, priceOrder } from "@/server/services/orders";

/**
 * The money audit of 2026-12-17, one test per defect it found and fixed. Every
 * row here is created and removed by this file; wallets it touched are
 * restored from their own ledgers.
 */

const D = Prisma.Decimal;
let patient: { id: string; walletId: string; startBalance: Prisma.Decimal } | null = null;
let labId: string | null = null;
let nurseId: string | null = null;
let driverId: string | null = null;
let ops: string | null = null;
const orderIds: string[] = [];

async function makeOrder(over: Partial<Prisma.OrderUncheckedCreateInput> = {}) {
  const order = await prisma.order.create({
    data: {
      orderNumber: `TEST-MONEY-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      patientId: patient!.id,
      patientName: "اختبار المال",
      patientPhone: "9647700000000",
      serviceType: "HOME_LAB_TEST",
      status: "NEW",
      source: "DIRECT",
      assignedLabId: labId,
      totalAmount: new D(1000),
      subtotal: new D(1000),
      ...over,
    },
  });
  orderIds.push(order.id);
  return order;
}

const post = (url: string, body: unknown, ctxId: string) =>
  new NextRequest(`http://localhost${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ops}` },
    body: JSON.stringify(body),
  }) as never as NextRequest & { __id: string };

beforeAll(async () => {
  const flag = await prisma.featureFlag.findUnique({ where: { key: "booking.electronic_deduction" } });
  const w = await prisma.patientWallet.findFirst({
    where: { balance: { gte: 5000 }, user: { role: "PATIENT", isActive: true } },
    select: { id: true, userId: true, balance: true },
  });
  const rule = await prisma.commissionRule.findFirst({
    where: { serviceType: "HOME_LAB_TEST", effectiveTo: null, contract: { isActive: true, partner: { deletedAt: null } } },
    include: { contract: { select: { partnerId: true } } },
  });
  const o = await prisma.user.findFirst({ where: { role: "OPERATIONS", isActive: true, deletedAt: null } });
  if (!flag?.isEnabled || !w || !rule || !o) return;
  patient = { id: w.userId, walletId: w.id, startBalance: w.balance };
  labId = rule.contract.partnerId;
  nurseId = (await prisma.partner.findFirst({ where: { type: "NURSE" }, select: { id: true } }))?.id ?? null;
  driverId = (await prisma.partner.findFirst({ where: { type: "DRIVER" }, select: { id: true } }))?.id ?? null;
  ops = await signAccessToken({ sub: o.id, role: "OPERATIONS", partnerId: null, doctorProfileId: null });
});

afterAll(async () => {
  if (!orderIds.length) return;
  const touched = await prisma.transaction.findMany({
    where: { orderId: { in: orderIds } },
    select: { walletId: true },
    distinct: ["walletId"],
  });
  await prisma.patientTransaction.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.debt.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.transaction.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.orderSettlement.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.orderTimeline.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.activityLog.deleteMany({ where: { entityId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  if (patient) await prisma.patientWallet.update({ where: { id: patient.walletId }, data: { balance: patient.startBalance } });
  for (const { walletId } of touched) {
    const [c, d] = await Promise.all([
      prisma.transaction.aggregate({ where: { walletId, type: "CREDIT" }, _sum: { amount: true } }),
      prisma.transaction.aggregate({ where: { walletId, type: "DEBIT" }, _sum: { amount: true } }),
    ]);
    await prisma.wallet.update({
      where: { id: walletId },
      data: { balance: new D(c._sum.amount ?? 0).minus(new D(d._sum.amount ?? 0)) },
    });
  }
});

const balance = async () =>
  (await prisma.patientWallet.findUniqueOrThrow({ where: { id: patient!.walletId } })).balance;

describe("patient wallet", () => {
  it("two payments at once charge once", async () => {
    if (!patient) return console.warn("SKIP: needs the deduction flag on and a funded patient");
    const order = await makeOrder();
    const before = await balance();
    await Promise.allSettled([payOrderFromWallet(order.id), payOrderFromWallet(order.id)]);
    expect((await balance()).toString()).toBe(before.minus(1000).toString());
    expect(await prisma.patientTransaction.count({ where: { orderId: order.id, type: "DEBIT" } })).toBe(1);
  });

  it("two refunds at once pay back once — exactly what was debited, not the current total", async () => {
    if (!patient) return console.warn("SKIP");
    const order = await makeOrder();
    await payOrderFromWallet(order.id);
    const afterPay = await balance();
    // Someone moves the total after payment (the API now refuses this; the
    // refund must not rely on it).
    await prisma.order.update({ where: { id: order.id }, data: { totalAmount: new D(1500) } });
    await Promise.allSettled([refundOrderToWallet({ orderId: order.id }), refundOrderToWallet({ orderId: order.id })]);
    expect((await balance()).toString()).toBe(afterPay.plus(1000).toString());
    expect(await prisma.patientTransaction.count({ where: { orderId: order.id, reason: "REFUND" } })).toBe(1);
  });

  it("«رفض» refunds a wallet-paid order, and refuses an order already under way", async () => {
    if (!patient || !ops) return console.warn("SKIP");
    const { POST } = await import("@/app/api/orders/[id]/reject/route");
    const paid = await makeOrder();
    await payOrderFromWallet(paid.id);
    const before = await balance();
    const res = await POST(post(`/api/orders/${paid.id}/reject`, { reason: "اختبار" }, paid.id), {
      params: Promise.resolve({ id: paid.id }),
    } as never);
    expect(res.status).toBe(200);
    expect((await balance()).toString()).toBe(before.plus(1000).toString());

    const started = await makeOrder({ status: "IN_PROGRESS" });
    const late = await POST(post(`/api/orders/${started.id}/reject`, {}, started.id), {
      params: Promise.resolve({ id: started.id }),
    } as never);
    expect(late.status).toBe(409);
  });

  it("a paid order cannot be re-priced", async () => {
    if (!patient) return console.warn("SKIP");
    const order = await makeOrder({ paymentStatus: "PAID", paymentMethod: "WALLET" });
    await expect(priceOrder({ orderId: order.id })).rejects.toThrowError(OrderError);
  });
});

describe("operations completing a cash order (#38)", () => {
  it("needs the cash confirmed, then records it as paid with the whole amount owed by the provider", async () => {
    if (!patient || !labId) return console.warn("SKIP");
    // The lab's HOME_LAB_TEST contract also pays a nurse and a driver.
    const order = await makeOrder({
      paymentStatus: "PENDING",
      totalAmount: null,
      subtotal: null,
      assignedNurseId: nurseId,
      assignedDriverId: driverId,
    });
    await priceOrder({ orderId: order.id });
    for (const s of TIMELINE_STEPS.slice(0, 10)) await advanceOrder({ orderId: order.id, stepCode: s.code });

    await expect(completeOrder({ orderId: order.id })).rejects.toThrowError(OrderError);

    const result = await completeOrder({ orderId: order.id, cashReceived: true });
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.status).toBe("COMPLETED");
    expect(after.paymentStatus).toBe("PAID");
    expect(after.paymentMethod).toBe("CASH");
    const debt = await prisma.debt.findFirstOrThrow({ where: { orderId: order.id } });
    expect(debt.partnerId).toBe(labId);
    expect(debt.amount.toString()).toBe(after.totalAmount!.toString());
    // And it can now be settled — it could not before.
    expect(result.settlementError).toBeNull();
    expect(result.settlement).not.toBeNull();
  });
});

describe("memberships", () => {
  it("two purchases at once charge once and make one membership", async () => {
    const { purchaseMembership } = await import("@/server/services/membership");
    const plan = await prisma.healthPlan.findFirst({
      where: { isActive: true, isComingSoon: false, price: { gt: 0 } },
      orderBy: { price: "asc" },
    });
    if (!plan) return console.warn("SKIP: no purchasable plan");
    // A funded patient with no live membership.
    const w = await prisma.patientWallet.findFirst({
      where: {
        balance: { gte: plan.price.times(2) },
        user: { role: "PATIENT", isActive: true, memberships: { none: { status: "ACTIVE", expiresAt: { gt: new Date() } } } },
      },
      select: { id: true, userId: true, balance: true },
    });
    if (!w) return console.warn("SKIP: no funded patient without a membership");
    const started = new Date();
    try {
      await Promise.allSettled([
        purchaseMembership({ userId: w.userId, planId: plan.id }),
        purchaseMembership({ userId: w.userId, planId: plan.id }),
      ]);
      const made = await prisma.membership.findMany({ where: { userId: w.userId, createdAt: { gte: started } } });
      expect(made).toHaveLength(1);
      const after = await prisma.patientWallet.findUniqueOrThrow({ where: { id: w.id } });
      // One debit for a first purchase; a renewal by the second call would add
      // a second, legitimate one — so either one or two periods, each paid.
      const debits = await prisma.patientTransaction.count({
        where: { walletId: w.id, type: "DEBIT", createdAt: { gte: started } },
      });
      const m = made[0];
      expect(after.balance.toString()).toBe(w.balance.minus(plan.price.times(debits)).toString());
      expect(m.pricePaid.toString()).toBe(plan.price.times(debits).toString());
    } finally {
      const made = await prisma.membership.findMany({ where: { userId: w.userId, createdAt: { gte: started } }, select: { id: true } });
      const ids = made.map((m) => m.id);
      await prisma.membershipEntitlement.deleteMany({ where: { membershipId: { in: ids } } });
      await prisma.membership.deleteMany({ where: { id: { in: ids } } });
      await prisma.patientTransaction.deleteMany({ where: { walletId: w.id, createdAt: { gte: started } } });
      await prisma.notification.deleteMany({ where: { userId: w.userId, createdAt: { gte: started } } });
      await prisma.patientWallet.update({ where: { id: w.id }, data: { balance: w.balance } });
    }
  });
});

describe("provider payouts and cash debts (#38/#39)", () => {
  it("a payout waits for open cash debts, and the balance can be set against part of a debt", async () => {
    const { recordPartnerTransfer, settleDebt, PartnerWalletError } = await import("@/server/services/partner-wallet");
    const admin = await prisma.user.findFirst({ where: { role: "SUPER_ADMIN", isActive: true } });
    // A nurse with a wallet and no open debts of their own, so the figures are ours.
    const nurse = await prisma.partner.findFirst({
      where: { type: "NURSE", deletedAt: null, wallet: { isNot: null }, debts: { none: { status: { notIn: ["paid", "cancelled"] } } } },
      select: { id: true, wallet: { select: { id: true, balance: true } } },
    });
    if (!admin || !nurse?.wallet) return console.warn("SKIP: no admin or debt-free nurse wallet");
    const start = nurse.wallet.balance;
    const started = new Date();
    let debtId: string | null = null;
    try {
      await recordPartnerTransfer({ partnerId: nurse.id, type: "CREDIT", amount: 35000, adminId: admin.id });
      const debt = await prisma.debt.create({
        data: { partnerId: nurse.id, amount: new D(start.plus(50000)), reason: "اختبار تحصيل نقدي", dueDate: new Date(Date.now() + 7 * 86_400_000) },
      });
      debtId = debt.id;

      // Owes more than the balance: no payout.
      await expect(
        recordPartnerTransfer({ partnerId: nurse.id, type: "DEBIT", amount: 35000, adminId: admin.id })
      ).rejects.toBeInstanceOf(PartnerWalletError);

      // The balance goes to the debt; the rest stays owed.
      const after = await settleDebt({ debtId: debt.id, partnerId: nurse.id, fromWallet: true, adminId: admin.id });
      expect(after.status).not.toBe("paid");
      expect(after.amount.toString()).toBe(new D(15000).toString());
      const w = await prisma.wallet.findUniqueOrThrow({ where: { id: nurse.wallet.id } });
      expect(w.balance.toString()).toBe("0");
    } finally {
      if (debtId) await prisma.debt.delete({ where: { id: debtId } });
      await prisma.transaction.deleteMany({ where: { walletId: nurse.wallet.id, createdAt: { gte: started } } });
      await prisma.activityLog.deleteMany({ where: { userId: admin.id, createdAt: { gte: started } } });
      await prisma.wallet.update({ where: { id: nurse.wallet.id }, data: { balance: start } });
    }
  });
});
