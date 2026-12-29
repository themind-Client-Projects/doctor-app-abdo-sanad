import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import type { Prisma, ServiceType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { cashHolderUnclear, completeOrder } from "@/server/services/orders";
import { completeByProvider } from "@/server/services/field-work";
import { checkReferralCompletion } from "@/server/services/referral-billing";
import { createPhoneOrder } from "@/server/services/phone-order";
import { bookableDoctor } from "./helpers-slot";
import type { Identity } from "@/lib/api-auth";

/**
 * 0 is a price. A discount that covers the whole amount left an order nobody
 * could finish: the call centre, the nurse and the lab were all told it was not
 * priced. Only `null` means that.
 */

const stamp = Date.now();
const orderIds: string[] = [];
const referralIds: string[] = [];
let campaignId: string | null = null;
/** The lab's contract floor, set aside: no discount goes under it. */
let floor: { contractId: string; minPrices: Prisma.JsonValue } | null = null;
let ops: { id: string; token: string };
let patient: { id: string; name: string; phone: string };
let nurse: { id: string; userId: string };
let driver: { id: string };
let lab: { id: string; userId: string; complexId: string; token: string };
let doctorPartner: string;

async function order(totalAmount: number | null, extra: Record<string, unknown> = {}) {
  const o = await prisma.order.create({
    data: {
      patientId: patient.id,
      patientName: patient.name,
      patientPhone: patient.phone,
      serviceType: "NURSING",
      status: "IN_PROGRESS",
      source: "DIRECT",
      totalAmount,
      assignedNurseId: nurse.id,
      timeline: { create: [1, 2, 3, 5, 6, 7].map((step) => ({ step, title: `خطوة ${step}`, completedAt: new Date() })) },
      ...extra,
    } as never,
  });
  orderIds.push(o.id);
  return o;
}
const accepted = (orderId: string) =>
  prisma.incomingWork.create({ data: { partnerId: nurse.id, sourceType: "order", sourceId: orderId, receivedAt: new Date() } });
const money = async (orderId: string) => ({
  ...(await prisma.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { status: true, paymentStatus: true, cashCollectedAt: true },
  })),
  debts: await prisma.debt.count({ where: { orderId } }),
  settlements: await prisma.orderSettlement.count({ where: { orderId } }),
});
const FREE_DONE = { status: "COMPLETED", paymentStatus: "PAID", cashCollectedAt: null, debts: 0, settlements: 0 };
const asNurse = (): Identity =>
  ({ userId: nurse.userId, role: "NURSE", partnerId: nurse.id, doctorProfileId: null }) as Identity;

async function referral(status: string, extra: Record<string, unknown> = {}) {
  const r = await prisma.complexReferral.create({
    data: {
      complexId: lab.complexId,
      fromPartnerId: doctorPartner,
      toPartnerId: lab.id,
      patientId: patient.id,
      patientName: patient.name,
      patientPhone: patient.phone,
      kind: "LAB",
      title: `اختبار إحالة مجانية ${stamp}`,
      serviceType: "LAB_TEST",
      status,
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
      ...extra,
    } as never,
    select: { id: true },
  });
  referralIds.push(r.id);
  return r.id;
}
const finish = async (id: string, body: Record<string, unknown> = {}) => {
  const { PATCH } = await import("@/app/api/referrals/[id]/route");
  return PATCH(
    new NextRequest(`http://localhost/api/referrals/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${lab.token}` },
      body: JSON.stringify({ status: "completed", resultSummary: "ضمن الحدود الطبيعية", ...body }),
    }),
    { params: Promise.resolve({ id }) } as never
  );
};

beforeAll(async () => {
  const o = await prisma.user.create({ data: { name: "موظف المجاني", phone: `test-free-${stamp}`, role: "OPERATIONS" } });
  ops = { id: o.id, token: await signAccessToken({ sub: o.id, role: "OPERATIONS", partnerId: null, doctorProfileId: null }) };
  const phone = `9647${String(stamp).slice(-9)}`;
  const p = await prisma.user.create({ data: { name: "مريض المجاني", phone, role: "PATIENT" } });
  patient = { id: p.id, name: p.name!, phone };
  const live = { status: "ACTIVE", deletedAt: null, user: { isActive: true, deletedAt: null } } as const;
  nurse = await prisma.partner.findFirstOrThrow({ where: { type: "NURSE", ...live }, orderBy: { id: "asc" }, select: { id: true, userId: true } });
  driver = await prisma.partner.findFirstOrThrow({ where: { type: "DRIVER", ...live }, orderBy: { id: "asc" }, select: { id: true } });
  // A lab with a rule, and a doctor in the same complex, as in referral-billing.
  const labs = await prisma.partner.findMany({
    where: {
      type: "LAB",
      ...live,
      complexId: { not: null },
      contract: { is: { isActive: true, commissionRules: { some: { serviceType: "LAB_TEST", effectiveTo: null } } } },
    },
    orderBy: { id: "asc" },
    select: { id: true, userId: true, complexId: true },
  });
  const doctor = await prisma.partner.findFirstOrThrow({
    where: { type: "DOCTOR", ...live, complexId: { in: labs.map((l) => l.complexId!) } },
    orderBy: { id: "asc" },
    select: { id: true, complexId: true },
  });
  doctorPartner = doctor.id;
  const l = labs.find((x) => x.complexId === doctor.complexId)!;
  lab = {
    id: l.id,
    userId: l.userId,
    complexId: l.complexId!,
    token: await signAccessToken({ sub: l.userId, role: "LAB", partnerId: l.id, doctorProfileId: null }),
  };
});

afterAll(async () => {
  if (floor) {
    await prisma.contract.update({ where: { id: floor.contractId }, data: { minPrices: floor.minPrices as Prisma.InputJsonValue } });
  }
  if (campaignId) await prisma.campaign.deleteMany({ where: { id: campaignId } });
  const opened = await prisma.complexReferral.findMany({ where: { id: { in: referralIds } }, select: { orderId: true } });
  const ids = [...orderIds, ...opened.flatMap((r) => (r.orderId ? [r.orderId] : []))];
  await prisma.incomingWork.deleteMany({ where: { sourceId: { in: [...ids, ...referralIds] } } });
  await prisma.referralEvent.deleteMany({ where: { referralId: { in: referralIds } } });
  await prisma.complexReferral.deleteMany({ where: { id: { in: referralIds } } });
  await prisma.debt.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.activityLog.deleteMany({ where: { OR: [{ entityId: { in: [...ids, ...referralIds] } }, { userId: ops.id }] } });
  await prisma.order.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: [ops.id, patient.id] } } });
});

describe("an order that costs nothing is completed (security-1)", () => {
  it("by the call centre: paid, with no cash, no debt and nothing to settle", async () => {
    const o = await order(0);
    const { POST } = await import("@/app/api/orders/[id]/complete/route");
    const res = await POST(
      new NextRequest(`http://localhost/api/orders/${o.id}/complete`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ops.token}` },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: o.id }) } as never
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ settled: true, settlementError: null });
    expect(await money(o.id)).toEqual(FREE_DONE);
  });

  it("asks nobody whose cash it is, though two providers share the work", async () => {
    const free = await order(0, { assignedDriverId: driver.id });
    const priced = await order(20_000, { assignedDriverId: driver.id });
    expect(await cashHolderUnclear(free.id)).toBe(false);
    expect(await cashHolderUnclear(priced.id)).toBe(true);
  });

  it("by the nurse, who confirms no cash", async () => {
    const o = await order(0);
    await accepted(o.id);
    expect(await completeByProvider(asNurse(), o.id, {})).toEqual({ settled: true, settlementError: null, cashCollected: false });
    expect(await money(o.id)).toEqual(FREE_DONE);
  });

  it("while one with no price is still refused, and a priced one still asks for its cash", async () => {
    const unpriced = await order(null);
    await expect(completeOrder({ orderId: unpriced.id, actorId: ops.id })).rejects.toMatchObject({ code: "NOT_PRICED" });
    await accepted(unpriced.id);
    await expect(completeByProvider(asNurse(), unpriced.id, {})).rejects.toMatchObject({ status: 422 });
    const priced = await order(20_000);
    await accepted(priced.id);
    await expect(completeByProvider(asNurse(), priced.id, {})).rejects.toMatchObject({ status: 422 });
  });
});

describe("a referral that costs nothing (security-1)", () => {
  it("asks for the cash while its section has a price", async () => {
    const id = await referral("sent");
    await expect(checkReferralCompletion(id, false)).rejects.toMatchObject({ status: 422 });
  });

  it("is finished from «received» and straight from «sent», with no cash asked", async () => {
    const c = await prisma.campaign.create({
      data: {
        name: `مجاناً ${stamp}`,
        discountType: "PERCENTAGE",
        discountValue: 100,
        startDate: new Date(Date.now() - 86_400_000),
        endDate: new Date(Date.now() + 86_400_000),
        targetServices: ["LAB_TEST" satisfies ServiceType],
        partnerId: lab.id,
        status: "APPROVED",
      },
    });
    campaignId = c.id;
    const contract = await prisma.contract.findUniqueOrThrow({ where: { partnerId: lab.id }, select: { id: true, minPrices: true } });
    floor = { contractId: contract.id, minPrices: contract.minPrices };
    await prisma.contract.update({ where: { id: contract.id }, data: { minPrices: {} } });

    for (const from of ["received", "sent"]) {
      const id = await referral("sent");
      if (from === "received") expect((await finish(id, { status: "received", resultSummary: undefined })).status).toBe(200);
      const res = await finish(id);
      expect(res.status, from).toBe(200);
      expect((await res.json()).data.billing).toMatchObject({ settled: true, settlementError: null });
      const { orderId } = await prisma.complexReferral.findUniqueOrThrow({ where: { id }, select: { orderId: true } });
      expect(await money(orderId!), from).toEqual(FREE_DONE);
    }
  });
});

describe("a free call taken by phone and «محفظة» chosen", () => {
  it("takes nothing from the wallet and reports no failed payment", async () => {
    const slot = await bookableDoctor("ONLINE");
    if (!slot) return console.warn("SKIP: no doctor with free hours");
    const key = "booking.electronic_deduction";
    const flag = await prisma.featureFlag.findUniqueOrThrow({ where: { key } });
    const contract = await prisma.contract.findUnique({ where: { partnerId: slot.partnerId }, select: { isActive: true } });
    const c = await prisma.campaign.create({
      data: {
        name: `مجاني ${stamp}`, discountType: "PERCENTAGE", discountValue: 100, partnerId: slot.partnerId, targetServices: ["ONLINE_CONSULT"],
        startDate: new Date(Date.now() - 86_400_000), endDate: new Date(Date.now() + 86_400_000),
      },
    });
    try {
      await prisma.featureFlag.update({ where: { key }, data: { isEnabled: true } });
      await prisma.contract.updateMany({ where: { partnerId: slot.partnerId }, data: { isActive: false } });
      const made = await createPhoneOrder(
        {
          patientId: patient.id, patientName: patient.name, patientPhone: patient.phone, serviceType: "ONLINE_CONSULT",
          priority: "NORMAL", source: "DIRECT", paymentMethod: "WALLET", providerId: slot.partnerId,
          slot: { date: new Date(slot.date), time: slot.times[0] },
        } as never,
        ops.id
      );
      orderIds.push(made.id);
      expect({ total: Number(made.totalAmount), paid: made.paid, paymentError: made.paymentError }).toEqual({ total: 0, paid: false, paymentError: null });
      expect(Number((await prisma.appointment.findUniqueOrThrow({ where: { id: made.appointmentId! } })).price)).toBe(0);
    } finally {
      await prisma.appointment.deleteMany({ where: { patientId: patient.id } });
      await prisma.featureFlag.update({ where: { key }, data: { isEnabled: flag.isEnabled } });
      await prisma.contract.updateMany({ where: { partnerId: slot.partnerId }, data: { isActive: contract?.isActive } });
      await prisma.campaign.delete({ where: { id: c.id } });
    }
  });
});
