import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { completeOrder, advanceOrder, getTimeline, priceOrder } from "@/server/services/orders";
import {
  acceptOrder,
  assignProvider,
  cancelOrder,
  holdOrder,
  presenceOf,
  rejectOrder,
  resumeOrder,
  transferOrder,
} from "@/server/services/order-dispatch";
import { describeOrders, BOARD_INCLUDE, orderDetail, searchOrderIds } from "@/server/services/order-board";
import { FIELD_DECLINE_REASONS, declineFieldOrder, type FieldDeclineReason } from "@/server/services/field-work";
import { creditWallet, debitWallet } from "@/server/services/patient-wallet";
import { createPhoneOrder } from "@/server/services/phone-order";
import { bookableDoctor } from "./helpers-slot";

/**
 * What the call centre decides about an order — the employee audit of
 * 2026-12-21. Real rows on the local copy, removed afterwards.
 */

const stamp = Date.now();
const orderIds: string[] = [];
const userIds: string[] = [];
const docIds: string[] = [];
let ops: { id: string; token: string };
let ops2: { id: string; token: string };
let patient: string;
let nurse: { id: string; userId: string };
let nurse2: { id: string; userId: string };
let labPartner: string;
let gov: { id: string; name: string };
/** An order whose contract pays all three, so «مكتمل» really settles. */
let settling: { assignedLabId: string; assignedNurseId: string; assignedDriverId: string; totalAmount: number };

async function makeOrder(data: Record<string, unknown> = {}, steps: number[] = [1]) {
  const o = await prisma.order.create({
    data: {
      patientId: patient,
      patientName: "اختبار التوزيع",
      patientPhone: "9647800009991",
      serviceType: "NURSING",
      status: "NEW",
      source: "DIRECT",
      timeline: { create: steps.map((step) => ({ step, title: `خطوة ${step}`, completedAt: new Date() })) },
      ...data,
    } as never,
  });
  orderIds.push(o.id);
  return o;
}
const read = (id: string) =>
  prisma.order.findUniqueOrThrow({ where: { id }, include: { timeline: { orderBy: { step: "asc" } }, orderSettlement: true, appointment: true } });
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; message: string }) => e);
const balance = async () => Number((await prisma.patientWallet.findUniqueOrThrow({ where: { userId: patient } })).balance);
/** As `payOrderFromWallet` leaves it; that one also asks the owner's switch, which may be off. */
async function pay(orderId: string) {
  const o = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  await debitWallet({ userId: patient, amount: Number(o.totalAmount), orderId });
  await prisma.order.update({ where: { id: orderId }, data: { paymentStatus: "PAID", paymentMethod: "WALLET" } });
}
const by = () => ({ actorId: ops.id });
const why = { reason: "اختبار", note: null };

function req(url: string, bearer: string, method = "GET", body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;

beforeAll(async () => {
  const staff = async (n: number) => {
    const u = await prisma.user.create({
      data: { name: `موظف اختبار ${n}`, phone: `test-ops-${stamp}-${n}`, role: "OPERATIONS", lastSeenAt: new Date() },
    });
    userIds.push(u.id);
    return { id: u.id, token: await signAccessToken({ sub: u.id, role: "OPERATIONS", partnerId: null, doctorProfileId: null }) };
  };
  ops = await staff(1);
  ops2 = await staff(2);
  const p = await prisma.user.create({ data: { name: "اختبار التوزيع", phone: "9647800009991", role: "PATIENT" } });
  userIds.push(p.id);
  patient = p.id;
  await creditWallet({ userId: patient, amount: 500_000, reason: "TOPUP", description: "اختبار" });

  const nurses = await prisma.partner.findMany({
    where: { type: "NURSE", status: "ACTIVE", deletedAt: null, user: { isActive: true, deletedAt: null } },
    select: { id: true, userId: true },
    take: 2,
  });
  [nurse, nurse2] = nurses;
  labPartner = (await prisma.partner.findFirstOrThrow({ where: { type: "LAB", status: "ACTIVE", deletedAt: null }, select: { id: true } })).id;
  gov = await prisma.governorate.findFirstOrThrow({ select: { id: true, name: true } });

  const rule = await prisma.commissionRule.findFirstOrThrow({
    where: { serviceType: "HOME_LAB_TEST", effectiveTo: null, contract: { isActive: true, partner: { type: "LAB", deletedAt: null, status: "ACTIVE" } } },
    select: { contract: { select: { partnerId: true } } },
  });
  const driver = await prisma.partner.findFirstOrThrow({ where: { type: "DRIVER", deletedAt: null }, select: { id: true } });
  settling = { assignedLabId: rule.contract.partnerId, assignedNurseId: nurse.id, assignedDriverId: driver.id, totalAmount: 20_000 };
});

afterAll(async () => {
  const touched = await prisma.transaction.findMany({ where: { orderId: { in: orderIds } }, select: { walletId: true }, distinct: ["walletId"] });
  await prisma.debt.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.incomingWork.deleteMany({ where: { sourceId: { in: [...orderIds, ...docIds] } } });
  await prisma.activityLog.deleteMany({ where: { entityId: { in: docIds } } });
  await prisma.prescription.deleteMany({ where: { id: { in: docIds } } });
  await prisma.transaction.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.orderSettlement.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.appointment.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.activityLog.deleteMany({ where: { OR: [{ entityId: { in: orderIds } }, { userId: { in: userIds } }] } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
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
});

describe("a completed order's money (finding 1)", () => {
  it("cannot be held, then cancelled: the patient would be refunded while the provider is paid", async () => {
    const before = await balance();
    const o = await makeOrder(
      { serviceType: "HOME_LAB_TEST", status: "IN_PROGRESS", ...settling },
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    );
    await pay(o.id);
    expect(await balance()).toBe(before - settling.totalAmount);
    const { settlement, settlementError } = await completeOrder({ orderId: o.id, actorId: ops.id });
    expect(settlementError).toBeNull();
    expect(settlement).not.toBeNull();

    for (const attempt of [
      () => holdOrder({ orderId: o.id, ...by(), ...why }),
      () => cancelOrder({ orderId: o.id, ...by(), ...why }),
      () => rejectOrder({ orderId: o.id, ...by(), ...why }),
      () => acceptOrder({ orderId: o.id, ...by() }),
      () => transferOrder({ orderId: o.id, ...by(), isAdmin: false, targetId: ops2.id }),
      () => assignProvider({ orderId: o.id, role: "LAB", partnerId: labPartner, ...by(), confirmMismatch: true }),
    ]) {
      expect((await refusal(attempt()))?.code).toBeDefined();
    }
    const after = await read(o.id);
    expect(after).toMatchObject({ status: "COMPLETED", paymentStatus: "PAID" });
    expect(after.orderSettlement?.status).toBe("SETTLED");
    expect(await balance()).toBe(before - settling.totalAmount);
  });

  it("refuses every change on an order already held after it was settled", async () => {
    const before = await balance();
    const o = await makeOrder({ serviceType: "HOME_LAB_TEST", status: "IN_PROGRESS", ...settling }, [
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    await pay(o.id);
    await completeOrder({ orderId: o.id, actorId: ops.id });
    // As the old hold left some of them.
    await prisma.order.update({ where: { id: o.id }, data: { status: "DELAYED" } });
    expect((await refusal(cancelOrder({ orderId: o.id, ...by(), ...why })))?.code).toBe("ALREADY_SETTLED");
    expect((await refusal(resumeOrder({ orderId: o.id, ...by() })))?.code).toBe("ALREADY_SETTLED");
    expect(await balance()).toBe(before - settling.totalAmount);
  });

  it("refunds a wallet-paid order once, however often it is cancelled", async () => {
    const before = await balance();
    const o = await makeOrder({ status: "ACCEPTED", assignedNurseId: nurse.id, totalAmount: 15_000 }, [1, 2]);
    await pay(o.id);
    await Promise.all([cancelOrder({ orderId: o.id, ...by(), ...why }), cancelOrder({ orderId: o.id, ...by(), ...why })]);
    expect(await balance()).toBe(before);
    expect((await read(o.id)).paymentStatus).toBe("REFUNDED");
  });
});

describe("two people at once", () => {
  it("one of accept and reject wins, and nothing revives a refused order", async () => {
    for (let i = 0; i < 4; i++) {
      const o = await makeOrder();
      const [a, r] = await Promise.allSettled([
        acceptOrder({ orderId: o.id, actorId: ops.id }),
        rejectOrder({ orderId: o.id, actorId: ops2.id, ...why }),
      ]);
      const status = (await read(o.id)).status;
      // Rejecting an order accepted a moment ago is allowed; the other way is not.
      expect(status).toBe("CANCELLED");
      expect(r.status).toBe("fulfilled");
      if (a.status === "rejected") expect((a.reason as Error).message).toContain("ملغي");
      expect((await refusal(acceptOrder({ orderId: o.id, ...by() })))?.code).toBe("INVALID_TRANSITION");
    }
  });

  it("never leaves a rejected order live with a nurse", async () => {
    for (let i = 0; i < 4; i++) {
      const o = await makeOrder({ status: "ACCEPTED" }, [1, 2]);
      const [r, a] = await Promise.allSettled([
        rejectOrder({ orderId: o.id, actorId: ops.id, ...why }),
        assignProvider({ orderId: o.id, role: "NURSE", partnerId: nurse.id, actorId: ops2.id, confirmMismatch: true }),
      ]);
      expect([r.status, a.status].filter((s) => s === "fulfilled")).toHaveLength(1);
      expect((await read(o.id)).status).toBe(r.status === "fulfilled" ? "CANCELLED" : "ASSIGNED");
    }
  });

  it("two employees accepting: one does, the other reads why not", async () => {
    const o = await makeOrder();
    const both = await Promise.allSettled([acceptOrder({ orderId: o.id, actorId: ops.id }), acceptOrder({ orderId: o.id, actorId: ops2.id })]);
    const lost = both.find((x) => x.status === "rejected") as PromiseRejectedResult;
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((lost.reason as Error).message).toContain("مقبول");
  });

  it("two employees assigning different nurses: one job, one nurse told", async () => {
    const o = await makeOrder({ status: "ACCEPTED" }, [1, 2]);
    const both = await Promise.allSettled(
      [nurse, nurse2].map((n) => assignProvider({ orderId: o.id, role: "NURSE", partnerId: n.id, ...by(), confirmMismatch: true }))
    );
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  });
});

describe("hold and resume (finding 3)", () => {
  it("stops the provider, and returns the order to the stage it was at", async () => {
    const o = await makeOrder({ status: "IN_PROGRESS", assignedNurseId: nurse.id, totalAmount: 10_000 }, [1, 2, 3, 5, 6, 7]);
    await holdOrder({ orderId: o.id, ...by(), reason: "العنوان غير واضح", note: "اتصلت مرتين" });
    expect((await refusal(advanceOrder({ orderId: o.id, stepCode: "SERVICE_DONE", actorId: nurse.userId })))?.message).toContain("معلّق");
    expect((await refusal(completeOrder({ orderId: o.id, cashReceived: true })))?.code).toBe("INVALID_TRANSITION");

    const notice = await prisma.notification.findFirst({ where: { userId: patient, title: "عُلِّق طلبك مؤقتاً" }, orderBy: { createdAt: "desc" } });
    expect(notice?.body).toContain("العنوان غير واضح");
    expect(notice?.body).not.toContain("اتصلت مرتين");

    expect((await resumeOrder({ orderId: o.id, ...by() })).status).toBe("IN_PROGRESS");
    expect((await completeOrder({ orderId: o.id, cashReceived: true, settle: false })).order.status).toBe("COMPLETED");
  });

  it("held while new, it is new again — and can still be accepted and assigned", async () => {
    const o = await makeOrder();
    await holdOrder({ orderId: o.id, ...by(), ...why });
    expect((await resumeOrder({ orderId: o.id, ...by() })).status).toBe("NEW");
    await acceptOrder({ orderId: o.id, ...by() });
    await assignProvider({ orderId: o.id, role: "NURSE", partnerId: nurse.id, ...by(), confirmMismatch: true });
    expect((await read(o.id)).timeline.map((t) => t.step)).toEqual([1, 2, 3]);
  });
});

describe("assigning (findings 4–8)", () => {
  it("sends the order on when the patient already chose who, in the same press", async () => {
    const o = await makeOrder({ assignedNurseId: nurse.id });
    const r = await acceptOrder({ orderId: o.id, ...by() });
    expect(r).toMatchObject({ status: "ASSIGNED", dispatched: true });
    expect((await read(o.id)).timeline.map((t) => t.step)).toEqual([1, 2, 3]);
    expect(await prisma.notification.count({ where: { userId: nurse.userId, title: "طلب جديد مسند إليك", body: { contains: o.orderNumber.slice(-8) } } })).toBe(1);
  });

  it("refuses a suspended provider, and asks before one who does not offer the service", async () => {
    const o = await makeOrder({ status: "ACCEPTED", serviceType: "NURSING", governorateId: gov.id }, [1, 2]);
    const asked = await refusal(assignProvider({ orderId: o.id, role: "LAB", partnerId: labPartner, ...by() }));
    expect(asked?.code).toBe("CONFIRM_NEEDED");
    expect(asked?.message).toContain("لا يقدّم خدمة");
    await prisma.partner.update({ where: { id: labPartner }, data: { status: "SUSPENDED" } });
    try {
      const stopped = await refusal(assignProvider({ orderId: o.id, role: "LAB", partnerId: labPartner, ...by(), confirmMismatch: true }));
      expect(stopped?.code).toBe("RULE");
    } finally {
      await prisma.partner.update({ where: { id: labPartner }, data: { status: "ACTIVE" } });
    }
    await assignProvider({ orderId: o.id, role: "LAB", partnerId: labPartner, ...by(), confirmMismatch: true });
    const log = (await orderDetail(o.id))!.log.find((l) => l.despite.length);
    expect(log?.by).toBe("موظف اختبار 1");
  });

  it("a new nurse starts from the beginning, and the old one's «موافق» goes", async () => {
    const o = await makeOrder({ status: "DELAYED", assignedNurseId: nurse.id }, [1, 2, 3, 5, 6, 7]);
    await prisma.incomingWork.create({ data: { partnerId: nurse.id, sourceType: "order", sourceId: o.id, receivedAt: new Date() } });
    await assignProvider({ orderId: o.id, role: "NURSE", partnerId: nurse2.id, ...by(), confirmMismatch: true });
    const after = await read(o.id);
    // Still on hold: «استئناف» lifts it, and puts it with the new nurse.
    expect(after).toMatchObject({ status: "DELAYED", assignedNurseId: nurse2.id });
    expect(after.timeline.map((t) => t.step)).toEqual([1, 2, 3]);
    expect(await prisma.incomingWork.count({ where: { sourceId: o.id } })).toBe(0);
    await resumeOrder({ orderId: o.id, ...by() });
    expect((await read(o.id)).status).toBe("ASSIGNED");
  });

  it("does not change the payer of a paid order at another price", async () => {
    const o = await makeOrder({ status: "ACCEPTED", assignedNurseId: nurse.id, totalAmount: 1_234, paymentStatus: "PAID", paymentMethod: "WALLET" }, [1, 2]);
    const r = await refusal(assignProvider({ orderId: o.id, role: "NURSE", partnerId: nurse2.id, ...by(), confirmMismatch: true }));
    // Another price, or none at all: either way the patient's money stands still.
    expect(r).not.toBeNull();
    expect((await read(o.id)).assignedNurseId).toBe(nurse.id);
  });

  it("takes a first price after work has started, and never a second", async () => {
    const o = await makeOrder({ serviceType: "HOME_LAB_TEST", status: "IN_PROGRESS", assignedLabId: settling.assignedLabId }, [1, 2, 3, 7]);
    await priceOrder({ orderId: o.id });
    expect((await read(o.id)).totalAmount).not.toBeNull();
    expect((await refusal(priceOrder({ orderId: o.id })))?.code).toBe("INVALID_TRANSITION");
  });

  it("moves the visit and its price with the doctor", async () => {
    const found = await bookableDoctor("ONLINE");
    const other = await prisma.partner.findFirst({
      where: {
        type: "DOCTOR",
        status: "ACTIVE",
        deletedAt: null,
        id: { not: found?.partnerId },
        user: { isActive: true, deletedAt: null, doctorProfile: { isNot: null } },
      },
      select: { id: true, user: { select: { doctorProfile: { select: { id: true } } } } },
    });
    if (!found || !other) return;
    const created = await createPhoneOrder(
      {
        patientId: patient,
        patientName: "اختبار التوزيع",
        patientPhone: "07800009991",
        serviceType: "ONLINE_CONSULT",
        priority: "NORMAL",
        source: "DIRECT",
        paymentMethod: "CASH",
        providerId: found.partnerId,
        slot: { date: new Date(found.date), time: found.times[0] },
      },
      ops.id
    );
    orderIds.push(created.id);
    expect((await read(created.id)).appointment).toMatchObject({ doctorId: found.doctorId, time: found.times[0] });
    expect((await read(created.id)).patientPhone).toBe("9647800009991");
    await acceptOrder({ orderId: created.id, ...by() });
    await assignProvider({ orderId: created.id, role: "DOCTOR", partnerId: other.id, ...by(), confirmMismatch: true });
    const after = await read(created.id);
    expect(after.appointment?.doctorId).toBe(other.user.doctorProfile!.id);
    expect(Number(after.appointment?.price)).toBe(Number(after.totalAmount));
  });
});

describe("a visit the doctor closed", () => {
  it("is ready to complete, and is not completed by itself", async () => {
    const found = await bookableDoctor("ONLINE");
    if (!found) return;
    const o = await makeOrder({ serviceType: "ONLINE_CONSULT", status: "ASSIGNED", assignedDoctorId: found.partnerId, totalAmount: 5_000 }, [1, 2, 3]);
    await prisma.appointment.create({
      data: { doctorId: found.doctorId, patientId: patient, type: "ONLINE", date: new Date(found.date), time: found.times[1], status: "completed", orderId: o.id },
    });
    const detail = (await orderDetail(o.id))!;
    expect(detail).toMatchObject({ status: "ASSIGNED", visit: "closed", next: "COMPLETED", readyToComplete: true });
    expect(detail.steps.filter((s) => s.applies).map((s) => s.code)).toEqual(["CREATED", "ACCEPTED", "ASSIGNED", "COMPLETED"]);
    const done = await completeOrder({ orderId: o.id, cashReceived: true, settle: false });
    expect(done.order.status).toBe("COMPLETED");
  });
});

describe("an online call that ended before anyone accepted its order", () => {
  const ended = async (over: Record<string, unknown> = {}) => {
    const found = (await bookableDoctor("ONLINE"))!;
    const o = await makeOrder({ serviceType: "ONLINE_CONSULT", assignedDoctorId: found.partnerId, totalAmount: 15_000, ...over });
    await prisma.appointment.create({
      data: {
        doctorId: found.doctorId,
        patientId: patient,
        type: "ONLINE",
        date: new Date(found.date),
        time: found.times[2],
        status: "completed",
        callStage: "ended",
        callEndedAt: new Date(),
        orderId: o.id,
      },
    });
    return { id: o.id, partnerId: found.partnerId };
  };
  const press = async (id: string, body: unknown) => {
    const { POST } = await import("@/app/api/orders/[id]/complete/route");
    const res = await POST(req(`/api/orders/${id}/complete`, ops.token, "POST", body), ctx(id));
    return { status: res.status, body: await res.json() };
  };

  it("is completed by one press, with the cash confirmed, once", async () => {
    const { id, partnerId } = await ended();
    expect(await orderDetail(id)).toMatchObject({ status: "NEW", visit: "closed", next: "COMPLETED", readyToComplete: true });
    expect((await press(id, {})).status).toBe(422);
    expect((await read(id)).status).toBe("NEW");

    const both = await Promise.all([press(id, { cashReceived: true }), press(id, { cashReceived: true })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const after = await read(id);
    expect(after).toMatchObject({ status: "COMPLETED", paymentStatus: "PAID", operationsEmployeeId: ops.id });
    // Who accepted it is on record; the steps nobody took are not made up.
    expect(after.timeline.map((t) => t.step)).toEqual([1, 2, 3, 11]);
    expect(after.timeline.filter((t) => t.step > 1).every((t) => t.completedBy === ops.id)).toBe(true);
    expect(await prisma.debt.findMany({ where: { orderId: id }, select: { partnerId: true } })).toEqual([{ partnerId }]);
    expect(await prisma.orderSettlement.count({ where: { orderId: id } })).toBeLessThanOrEqual(1);
    expect(await prisma.notification.count({ where: { userId: patient, title: "اكتمل طلبك", body: { contains: after.orderNumber.slice(-8) } } })).toBe(1);
  });

  it("not without a price, and not while held or once cancelled", async () => {
    const unpriced = await ended({ totalAmount: null });
    expect((await press(unpriced.id, { cashReceived: true })).status).toBe(422);
    for (const status of ["DELAYED", "CANCELLED"]) {
      const { id } = await ended({ status });
      expect((await press(id, { cashReceived: true })).status, status).toBe(409);
      expect(await read(id)).toMatchObject({ status, paymentStatus: "PENDING" });
    }
  });

  it("and the patient's card says where the call is", async () => {
    const found = (await bookableDoctor("ONLINE"))!;
    const o = await makeOrder({ serviceType: "ONLINE_CONSULT", assignedDoctorId: found.partnerId });
    const visit = await prisma.appointment.create({
      data: { doctorId: found.doctorId, patientId: patient, type: "ONLINE", date: new Date(found.date), time: found.times[3], status: "scheduled", orderId: o.id },
    });
    const { GET } = await import("@/app/api/v1/me/bookings/route");
    const token = await signAccessToken({ sub: patient, role: "PATIENT", partnerId: null, doctorProfileId: null });
    const card = async () => {
      const { data } = await (await GET(req("/api/v1/me/bookings", token), {} as never)).json();
      return [...data.upcoming, ...data.past].find((c: { id: string }) => c.id === visit.id) as { statusLabel: string; canCancel: boolean };
    };
    const at = (data: Record<string, unknown>) => prisma.appointment.update({ where: { id: visit.id }, data });
    const waiting = await card();
    expect(waiting.canCancel).toBe(true);
    await at({ callStage: "calling" });
    expect(await card()).toMatchObject({ statusLabel: "جاري الاتصال بك", canCancel: false });
    await at({ callStage: "in_session" });
    expect((await card()).statusLabel).toBe("الاستشارة جارية الآن");
    await at({ callStage: "ended", status: "completed" });
    expect((await card()).statusLabel).toBe("انتهت الاستشارة");
  });
});

describe("a doctor's request and the order it opened", () => {
  type Lab = { id: string; userId: string; token: string };
  let labs: Lab[];
  let doctorId: string;
  beforeAll(async () => {
    const rows = await prisma.partner.findMany({
      where: { type: "LAB", status: "ACTIVE", deletedAt: null, user: { isActive: true, deletedAt: null } },
      select: { id: true, userId: true },
      take: 2,
    });
    labs = await Promise.all(
      rows.map(async (r) => ({ ...r, token: await signAccessToken({ sub: r.userId, role: "LAB", partnerId: r.id, doctorProfileId: null }) }))
    );
    doctorId = (await prisma.doctorProfile.findFirstOrThrow({ where: { user: { partner: { isNot: null } } }, select: { id: true } })).id;
  });
  const act = async (lab: Lab, docId: string, body: unknown) => {
    const { POST } = await import("@/app/api/incoming/[source]/[id]/route");
    return POST(req(`/api/incoming/prescription/${docId}`, lab.token, "POST", body), {
      params: Promise.resolve({ source: "prescription", id: docId }),
    } as never);
  };
  /** The doctor asked the first lab; it pressed «استلمت», which opened the order. */
  const received = async () => {
    const doc = await prisma.prescription.create({
      data: { patientId: patient, doctorId, kind: "LAB", status: "new", routeVia: "DIRECT", recipientId: labs[0].id, details: { tests: ["CBC"] }, medications: [], sentAt: new Date() },
    });
    docIds.push(doc.id);
    expect((await act(labs[0], doc.id, { action: "receive" })).status).toBe(200);
    const { orderId } = await prisma.prescription.findUniqueOrThrow({ where: { id: doc.id } });
    orderIds.push(orderId!);
    return { docId: doc.id, orderId: orderId! };
  };
  const to = (orderId: string, lab: Lab) => assignProvider({ orderId, role: "LAB", partnerId: lab.id, ...by(), confirmMismatch: true });

  it("go to the new lab together, and the first has nothing left of it", async () => {
    const { docId, orderId } = await received();
    await to(orderId, labs[1]);
    expect((await read(orderId)).assignedLabId).toBe(labs[1].id);
    expect(await prisma.prescription.findUniqueOrThrow({ where: { id: docId } })).toMatchObject({ recipientId: labs[1].id, status: "new", orderId });
    expect((await act(labs[0], docId, { action: "prepare" })).status).toBeGreaterThanOrEqual(400);
    // The new lab takes it up on the same order: the patient is not billed twice.
    expect((await act(labs[1], docId, { action: "receive" })).status).toBe(200);
    expect(await prisma.order.count({ where: { intake: { path: ["fromPrescriptionId"], equals: docId } } })).toBe(1);
  });

  it("stay where they are once a sample is on them", async () => {
    const { docId, orderId } = await received();
    const sample = await prisma.labSample.create({ data: { labId: labs[0].id, prescriptionId: docId, sampleType: "دم" } });
    const r = await refusal(to(orderId, labs[1]));
    await prisma.labSample.delete({ where: { id: sample.id } });
    expect(r?.message).toContain("سُجّلت عينة");
    expect((await read(orderId)).assignedLabId).toBe(labs[0].id);
    expect((await prisma.prescription.findUniqueOrThrow({ where: { id: docId } })).recipientId).toBe(labs[0].id);
  });

  it("the request comes back to the call centre when its order is cancelled", async () => {
    const { docId, orderId } = await received();
    await cancelOrder({ orderId, ...by(), ...why });
    expect(await prisma.prescription.findUniqueOrThrow({ where: { id: docId } })).toMatchObject({
      orderId: null,
      recipientId: null,
      status: "new",
      routeVia: "CALL_CENTRE",
      routedAt: null,
    });
    expect((await act(labs[0], docId, { action: "prepare" })).status).toBeGreaterThanOrEqual(400);
  });

  it("so does an «أخرى» request the employee made into a service order", async () => {
    const doc = await prisma.prescription.create({
      data: { patientId: patient, doctorId, kind: "OTHER", status: "new", routeVia: "CALL_CENTRE", details: {}, medications: [], sentAt: new Date() },
    });
    docIds.push(doc.id);
    const o = await makeOrder({ intake: { fromPrescriptionId: doc.id } });
    await prisma.prescription.update({ where: { id: doc.id }, data: { orderId: o.id, routedAt: new Date(), routedById: ops.id } });
    await cancelOrder({ orderId: o.id, ...by(), ...why });
    expect(await prisma.prescription.findUniqueOrThrow({ where: { id: doc.id } })).toMatchObject({
      orderId: null,
      routedAt: null,
      status: "new",
      routeVia: "CALL_CENTRE",
    });
  });

  it("come back together when the new lab refuses, and the employee is told", async () => {
    const { docId, orderId } = await received();
    await prisma.order.update({ where: { id: orderId }, data: { operationsEmployeeId: ops.id } });
    await to(orderId, labs[1]);
    expect((await act(labs[1], docId, { action: "reject", reason: "other", note: "الجهاز معطّل" })).status).toBe(200);
    expect(await read(orderId)).toMatchObject({ status: "ACCEPTED", assignedLabId: null });
    const [shown] = await describeOrders([await prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: BOARD_INCLUDE })]);
    expect(shown.refusal?.reason).toContain("الجهاز معطّل");
    expect(await prisma.notification.count({ where: { userId: ops.id, body: { contains: "الجهاز معطّل" } } })).toBe(1);
    // And are placed again from the same screen.
    await to(orderId, labs[0]);
    expect((await prisma.prescription.findUniqueOrThrow({ where: { id: docId } })).recipientId).toBe(labs[0].id);
  });
});

describe("steps say only what is true (finding 7)", () => {
  it("nobody is on the way before somebody is assigned", async () => {
    const o = await makeOrder({ status: "ACCEPTED" }, [1, 2]);
    expect((await refusal(advanceOrder({ orderId: o.id, stepCode: "IN_TRANSIT" })))?.code).toBe("NO_PROVIDER");
    expect((await refusal(advanceOrder({ orderId: o.id, stepCode: "ASSIGNED" })))?.code).toBe("NO_PROVIDER");
  });

  it("«تم إشعار المريض» tells the patient, once", async () => {
    const assignedPharmacyId = (await prisma.partner.findFirstOrThrow({ where: { type: "PHARMACY" } })).id;
    const o = await makeOrder({ serviceType: "PHARMACY_DISPENSE", status: "IN_PROGRESS", assignedPharmacyId }, [1, 2, 3, 4, 7, 8]);
    await advanceOrder({ orderId: o.id, stepCode: "PATIENT_NOTIFIED", actorId: ops.id });
    expect(await prisma.notification.count({ where: { userId: patient, title: "انتهت الخدمة المطلوبة", body: { contains: o.orderNumber.slice(-8) } } })).toBe(1);
  });

  it("completing a lab order with no result is asked about first", async () => {
    const o = await makeOrder({ serviceType: "LAB_TEST", status: "IN_PROGRESS", assignedLabId: labPartner, totalAmount: 5_000 }, [1, 2, 3, 4, 7, 8, 10]);
    const { POST } = await import("@/app/api/orders/[id]/complete/route");
    const first = await POST(req(`/api/orders/${o.id}/complete`, ops.token, "POST", { cashReceived: true }), ctx(o.id));
    expect(first.status).toBe(422);
    expect((await first.json()).error).toContain("دون نتيجة");
    expect((await read(o.id)).status).toBe("IN_PROGRESS");
    const steps = await getTimeline(o.id);
    expect(steps.find((s) => s.step === 9)?.completed).toBe(false);
  });

  it("asks who has the cash when two providers share the order", async () => {
    const pharmacy = (await prisma.partner.findFirstOrThrow({ where: { type: "PHARMACY" } })).id;
    const driver = (await prisma.partner.findFirstOrThrow({ where: { type: "DRIVER" } })).id;
    const o = await makeOrder(
      { serviceType: "MEDICINE_DELIVERY", status: "IN_PROGRESS", assignedPharmacyId: pharmacy, assignedDriverId: driver, totalAmount: 7_000 },
      [1, 2, 3, 4, 5, 6, 7, 8, 10]
    );
    const { POST } = await import("@/app/api/orders/[id]/complete/route");
    expect((await POST(req("/x", ops.token, "POST", { cashReceived: true }), ctx(o.id))).status).toBe(422);
    expect((await POST(req("/x", ops.token, "POST", { cashReceived: true, cashHolderId: driver }), ctx(o.id))).status).toBe(200);
    expect(await prisma.debt.findMany({ where: { orderId: o.id }, select: { partnerId: true } })).toEqual([{ partnerId: driver }]);
    // The employee recorded it for him, so he is told he owes it.
    const told = { type: "debt", user: { partner: { id: driver } }, body: { contains: o.orderNumber.slice(-8) } };
    expect(await prisma.notification.count({ where: told })).toBe(1);
    await prisma.notification.deleteMany({ where: told });
  });
});

describe("whose order it is (finding 18)", () => {
  it("stays with its owner when a colleague acts on it, and is handed over with a notice", async () => {
    const o = await makeOrder();
    await acceptOrder({ orderId: o.id, actorId: ops.id });
    await holdOrder({ orderId: o.id, actorId: ops2.id, ...why });
    expect((await read(o.id)).operationsEmployeeId).toBe(ops.id);
    // The owner is at the desk: it is theirs to hand over.
    expect((await refusal(transferOrder({ orderId: o.id, actorId: ops2.id, isAdmin: false, targetId: ops2.id })))?.code).toBe("FORBIDDEN");
    expect((await refusal(transferOrder({ orderId: o.id, actorId: ops.id, isAdmin: false, targetId: ops.id })))?.code).toBe("RULE");
    await transferOrder({ orderId: o.id, actorId: ops.id, isAdmin: false, targetId: ops2.id });
    expect((await read(o.id)).operationsEmployeeId).toBe(ops2.id);
    expect(await prisma.notification.count({ where: { userId: ops2.id, title: "حُوِّل إليك طلب" } })).toBe(1);
    // Gone home: anyone may take it.
    await prisma.user.update({ where: { id: ops2.id }, data: { lastSeenAt: new Date(Date.now() - 20 * 60_000) } });
    await transferOrder({ orderId: o.id, actorId: ops.id, isAdmin: false, targetId: ops.id });
    expect((await read(o.id)).operationsEmployeeId).toBe(ops.id);
    await prisma.user.update({ where: { id: ops2.id }, data: { lastSeenAt: new Date() } });
  });

  it("knows who is at the desk", () => {
    const now = Date.now();
    const u = (ago: number, availability?: string) => ({
      isActive: true,
      lastSeenAt: new Date(now - ago * 60_000),
      employeeStatus: availability ? { availability } : null,
    });
    expect(presenceOf(u(1), now)).toBe("AVAILABLE");
    expect(presenceOf(u(1, "ON_BREAK"), now)).toBe("ON_BREAK");
    expect(presenceOf(u(16, "AVAILABLE"), now)).toBe("ABSENT");
  });
});

describe("a provider's refusal (finding 9)", () => {
  it("reaches the employee, with who and why", async () => {
    const o = await makeOrder({ status: "ASSIGNED", assignedNurseId: nurse.id, operationsEmployeeId: ops.id }, [1, 2, 3]);
    const reason = Object.keys(FIELD_DECLINE_REASONS)[0] as FieldDeclineReason;
    await declineFieldOrder({ userId: nurse.userId, role: "NURSE", partnerId: nurse.id, doctorProfileId: null }, o.id, reason);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, include: BOARD_INCLUDE });
    const [shown] = await describeOrders([row]);
    expect(shown.status).toBe("ACCEPTED");
    expect(shown.refusal?.by).toBeTruthy();
    expect(row.timeline.map((t) => t.step)).toEqual([1, 2]);
    expect(await prisma.notification.count({ where: { userId: ops.id, title: { contains: "رفض المنفّذ" }, body: { contains: row.orderNumber.slice(-8) } } })).toBe(1);
  });
});

describe("a lab refuses after the nurse set out", () => {
  const listed = async (query: string) => {
    const { GET } = await import("@/app/api/orders/route");
    const res = await GET(req(`/api/orders?limit=100&${query}`, ops.token), {} as never);
    expect(res.status).toBe(200);
    return ((await res.json()).data as { id: string }[]).map((r) => r.id);
  };

  it("the order returns to the dispatch board, and another lab takes the empty place while she goes on", async () => {
    const o = await makeOrder({ serviceType: "HOME_LAB_TEST", status: "IN_TRANSIT", assignedNurseId: nurse.id }, [1, 2, 3, 4]);
    expect(await listed("dispatchable=1")).not.toContain(o.id);

    await prisma.incomingWork.create({
      data: { partnerId: labPartner, sourceType: "order", sourceId: o.id, rejectedAt: new Date(), rejectReason: "other" },
    });
    expect(await listed("dispatchable=1")).toContain(o.id);

    await assignProvider({ orderId: o.id, role: "LAB", partnerId: labPartner, ...by(), confirmMismatch: true });
    expect(await read(o.id)).toMatchObject({ status: "IN_TRANSIT", assignedLabId: labPartner, assignedNurseId: nurse.id });
    expect(await listed("dispatchable=1")).not.toContain(o.id);
  });

  it("but the nurse at work is not changed without «تعليق»", async () => {
    const o = await makeOrder({ status: "IN_PROGRESS", assignedNurseId: nurse.id }, [1, 2, 3, 4]);
    const r = await refusal(assignProvider({ orderId: o.id, role: "NURSE", partnerId: nurse2.id, ...by(), confirmMismatch: true }));
    expect(r?.message).toContain("علّقه أولاً");
    expect((await read(o.id)).assignedNurseId).toBe(nurse.id);
  });
});

describe("the home cards open the orders they count", () => {
  it("«أُغلقت اليوم», «في الميدان» and the lab's orders with no sample", async () => {
    const { GET } = await import("@/app/api/orders/route");
    const ids = async (query: string) =>
      ((await (await GET(req(`/api/orders?limit=100&${query}`, ops.token), {} as never)).json()).data as { id: string }[]).map((r) => r.id);
    const done = await makeOrder({ status: "COMPLETED", assignedNurseId: nurse.id }, [1, 11]);
    const old = await makeOrder({ status: "COMPLETED" }, [1]);
    await prisma.orderTimeline.create({ data: { orderId: old.id, step: 11, title: "مكتمل", completedAt: new Date(Date.now() - 3 * 86_400_000) } });
    const out = await makeOrder({ status: "IN_TRANSIT", assignedNurseId: nurse.id });
    const accepted = await makeOrder({ status: "ACCEPTED", assignedNurseId: nurse.id });

    const today = await ids("status=COMPLETED&closed=today");
    expect(today).toContain(done.id);
    expect(today).not.toContain(old.id);
    const field = await ids("field=1");
    expect(field).toContain(out.id);
    expect(field).not.toContain(accepted.id);
    expect(field).not.toContain(done.id);

    expect(await ids("status=COMPLETED&unsampled=1")).toContain(done.id);
    const sample = await prisma.labSample.create({ data: { labId: labPartner, orderId: done.id, sampleType: "دم" } });
    expect(await ids("status=COMPLETED&unsampled=1")).not.toContain(done.id);
    await prisma.labSample.delete({ where: { id: sample.id } });
  });
});

describe("the phone (findings 10, 11, 15)", () => {
  it("finds an order by the number as it is dialled, and by its own number alone", async () => {
    const o = await makeOrder({ patientPhone: "9647809998887" });
    for (const q of ["07809998887", "+9647809998887", "7809998887"]) expect(await searchOrderIds(q)).toContain(o.id);
    expect(await searchOrderIds(o.orderNumber)).toEqual([o.id]);
  });

  it("asks for what the service needs, and charges nobody it cannot charge", async () => {
    const base = {
      patientId: patient,
      patientName: "اختبار",
      patientPhone: "9647800009991",
      priority: "NORMAL" as const,
      source: "DIRECT" as const,
      governorateId: gov.id,
    };
    expect((await refusal(createPhoneOrder({ ...base, serviceType: "HOME_VISIT", paymentMethod: "CASH" }, ops.id)))?.message).toContain("العنوان");
    expect((await refusal(createPhoneOrder({ ...base, serviceType: "TAXI", address: "ش", paymentMethod: "CASH" }, ops.id)))?.message).toContain("وجهة");
    expect((await refusal(createPhoneOrder({ ...base, serviceType: "NURSING", address: "ش", paymentMethod: "WALLET" }, ops.id)))?.message).toContain("المحفظة");
    const made = await createPhoneOrder({ ...base, serviceType: "NURSING", address: "ش", paymentMethod: "CASH" }, ops.id);
    orderIds.push(made.id);
    expect(await prisma.notification.count({ where: { userId: patient, title: "تم تسجيل طلبك", body: { contains: made.orderNumber.slice(-8) } } })).toBe(1);
  });
});

describe("what an employee may read (finding 17)", () => {
  it("not the owner's money", async () => {
    const routes = [
      [(await import("@/app/api/settlements/route")).GET, "/api/settlements"],
      [(await import("@/app/api/transactions/route")).GET, "/api/transactions"],
      [(await import("@/app/api/invoices/route")).GET, "/api/invoices"],
    ] as const;
    for (const [GET, url] of routes) expect((await GET(req(url, ops.token), {} as never)).status, url).toBe(403);
  });

  it("and a nurse not the patient's number before «موافق»", async () => {
    const o = await makeOrder({ status: "ASSIGNED", assignedNurseId: nurse.id, notes: "سر" }, [1, 2, 3]);
    const token = await signAccessToken({ sub: nurse.userId, role: "NURSE", partnerId: nurse.id, doctorProfileId: null });
    const { GET } = await import("@/app/api/orders/[id]/route");
    const row = (await (await GET(req(`/api/orders/${o.id}`, token), ctx(o.id))).json()).data;
    expect(row).toMatchObject({ patientPhone: null, notes: null });
    expect(row.callLogs).toBeUndefined();
  });
});
