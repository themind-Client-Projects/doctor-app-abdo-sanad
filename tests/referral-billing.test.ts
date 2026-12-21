import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * #28 — a doctor refers a patient to a section of the same complex: the lab, and
 * since the owner's answer of 2026-12-21 the pharmacy too. The section's
 * «استلمت» opens a priced order carrying the doctor as referrer; finishing the
 * referral (with the cash confirmed) completes it, and settlement pays the
 * doctor the complex's referral rate out of the lab's share.
 *
 * Real partners from the seed, driven through the real referral route as the
 * lab. Every row made here is removed, and every wallet it touched is
 * recomputed from its ledger.
 */

const D = Prisma.Decimal;

const SECTIONS = [
  { type: "LAB", service: "LAB_TEST", slot: "assignedLabId" },
  { type: "PHARMACY", service: "PHARMACY_DISPENSE", slot: "assignedPharmacyId" },
] as const;

describe.each(SECTIONS)("a referral to a $type", ({ type, service, slot }) => {
let lab: { partnerId: string; token: string } | null = null;
let doctorPartnerId: string | null = null;
let complex: { id: string; referralRate: Prisma.Decimal | null } | null = null;
let referralId: string | null = null;
let orderId: string | null = null;

const patch = (body: unknown) =>
  import("@/app/api/referrals/[id]/route").then(({ PATCH }) =>
    PATCH(
      new NextRequest(`http://localhost/api/referrals/${referralId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", authorization: `Bearer ${lab!.token}` },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: referralId! }) } as never
    )
  );

beforeAll(async () => {
  // A lab in a complex with a live LAB_TEST rule, and a doctor in that complex.
  const labPartner = await prisma.partner.findFirst({
    where: {
      type,
      status: "ACTIVE",
      deletedAt: null,
      complexId: { not: null },
      contract: { is: { isActive: true, commissionRules: { some: { serviceType: service, effectiveTo: null } } } },
    },
    select: { id: true, userId: true, complexId: true },
  });
  if (!labPartner?.complexId) return;
  const doctor = await prisma.partner.findFirst({
    where: { type: "DOCTOR", status: "ACTIVE", deletedAt: null, complexId: labPartner.complexId },
    select: { id: true },
  });
  const patient = await prisma.user.findFirst({
    where: { role: "PATIENT", isActive: true, deletedAt: null, name: { not: null }, phone: { not: null } },
  });
  if (!doctor || !patient) return;
  lab = {
    partnerId: labPartner.id,
    token: await signAccessToken({ sub: labPartner.userId, role: type, partnerId: labPartner.id, doctorProfileId: null }),
  };
  doctorPartnerId = doctor.id;
  complex = await prisma.medicalComplex.findUniqueOrThrow({
    where: { id: labPartner.complexId },
    select: { id: true, referralRate: true },
  });
  // The admin's rate for this complex: 10% to the referring doctor.
  await prisma.medicalComplex.update({ where: { id: complex.id }, data: { referralRate: new D(10) } });

  const r = await prisma.complexReferral.create({
    data: {
      complexId: labPartner.complexId,
      fromPartnerId: doctor.id,
      toPartnerId: labPartner.id,
      patientId: patient.id,
      patientName: patient.name!,
      patientPhone: patient.phone!,
      kind: type,
      title: "اختبار #28 — فحص دم شامل",
      serviceType: service,
      status: "sent",
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    },
    select: { id: true },
  });
  referralId = r.id;
});

afterAll(async () => {
  if (complex) await prisma.medicalComplex.update({ where: { id: complex.id }, data: { referralRate: complex.referralRate } });
  if (orderId) {
    const touched = await prisma.transaction.findMany({ where: { orderId }, select: { walletId: true }, distinct: ["walletId"] });
    const settlement = await prisma.orderSettlement.findUnique({ where: { orderId }, select: { id: true } });
    if (settlement) await prisma.settlementShare.deleteMany({ where: { settlementId: settlement.id } });
    await prisma.orderSettlement.deleteMany({ where: { orderId } });
    await prisma.transaction.deleteMany({ where: { orderId } });
    await prisma.debt.deleteMany({ where: { orderId } });
    await prisma.complexReferral.updateMany({ where: { orderId }, data: { orderId: null } });
    await prisma.couponRedemption.deleteMany({ where: { orderId } });
    await prisma.orderTimeline.deleteMany({ where: { orderId } });
    await prisma.order.delete({ where: { id: orderId } }).catch(() => undefined);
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
  }
  if (referralId) {
    await prisma.referralEvent.deleteMany({ where: { referralId } });
    await prisma.complexReferral.delete({ where: { id: referralId } }).catch(() => undefined);
  }
});

describe("a referral inside a complex is billed (#28)", () => {
  it("«استلمت» opens a priced order for the lab, carrying the referring doctor", async () => {
    if (!lab || !referralId) return console.warn("SKIP: no lab with a LAB_TEST rule and a doctor in its complex");
    const res = await patch({ status: "received" });
    expect(res.status).toBe(200);
    const ref = await prisma.complexReferral.findUniqueOrThrow({ where: { id: referralId }, select: { orderId: true } });
    expect(ref.orderId).not.toBeNull();
    orderId = ref.orderId;
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId! } });
    expect(order[slot]).toBe(lab.partnerId);
    expect(order.serviceType).toBe(service);
    expect(order.referringPartnerId).toBe(doctorPartnerId);
    expect(order.source).toBe("COMPLEX");
    expect(order.status).toBe("ASSIGNED");
    expect(order.totalAmount).not.toBeNull();
    expect(order.orderNumber).toMatch(/^WR-\d{4,}$/);
  });

  it("finishing it needs the cash confirmed, then pays the doctor the complex's rate", async () => {
    if (!lab || !referralId || !orderId) return console.warn("SKIP");
    const unconfirmed = await patch({ status: "completed", resultSummary: "النتائج ضمن الحدود الطبيعية" });
    expect(unconfirmed.status).toBe(422);

    const res = await patch({ status: "completed", resultSummary: "النتائج ضمن الحدود الطبيعية", cashReceived: true });
    expect(res.status).toBe(200);
    const { billing } = (await res.json()).data;

    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.status).toBe("COMPLETED");
    expect(order.paymentStatus).toBe("PAID");
    expect(order.paymentMethod).toBe("CASH");
    const debt = await prisma.debt.findFirstOrThrow({ where: { orderId } });
    expect(debt.partnerId).toBe(lab.partnerId);
    expect(debt.amount.toString()).toBe(order.totalAmount!.toString());

    expect(billing.settlementError).toBeNull();
    const settlement = await prisma.orderSettlement.findUniqueOrThrow({
      where: { orderId },
      include: { shares: true },
    });
    const referrer = settlement.shares.find((s) => s.party === "REFERRER");
    expect(referrer?.partnerId).toBe(doctorPartnerId);
    expect(referrer?.percentage.toString()).toBe("10");
    // «وتبقى حصة التطبيق كما هي»: the doctor's 10% came out of the section's
    // share; the app keeps exactly what its contract says.
    const rule = await prisma.commissionRule.findFirstOrThrow({
      where: { serviceType: service, effectiveTo: null, contract: { partnerId: lab.partnerId } },
    });
    const pct = (party: string) => settlement.shares.find((s) => s.party === party)?.percentage.toString();
    expect(pct("WARID")).toBe(rule.waridShare.toString());
    expect(pct("PARTNER")).toBe(rule.partnerShare.plus(rule.referralShare).minus(10).toString());

    const total = settlement.shares.reduce((a, s) => a.plus(s.amount), new D(0));
    expect(total.toString()).toBe(order.totalAmount!.toString());
  });
});
});
