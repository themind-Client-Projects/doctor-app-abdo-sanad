import { Prisma, type ServiceType } from "@prisma/client";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { isLockedFor, membershipDiscountFor } from "@/server/services/membership";
import { OrderError, priceOrder, updateTrip } from "@/server/services/orders";
import { largestDiscount, quoteService } from "@/server/services/pricing";

/**
 * The owner's answers of 2026-12-21:
 *  1. «يطبق اكبر خصم واحد فقط ولاتجتمع الخصومات مع بعضها»
 *  2. «لايطبق خصم العضوية على الخدمات المكتوب عليها (غير مشمول)»
 *  3. «اذا ذهاب واياب ضعف السعر»
 *
 * Rows are this file's own and are removed after.
 */
const D = (n: number | string) => new Prisma.Decimal(n);
const TAG = `ONEDISC${Date.now()}`;
const orderIds: string[] = [];
let patientId = "";
let membershipId = "";
let labId: string | null = null;
let driverId: string | null = null;
let ops: string | null = null;

async function makeOrder(over: Partial<Prisma.OrderUncheckedCreateInput>) {
  const order = await prisma.order.create({
    data: {
      orderNumber: `TEST-${TAG}-${orderIds.length}`,
      patientId,
      patientName: "اختبار الخصم الواحد",
      patientPhone: "9647700000000",
      serviceType: "TAXI",
      status: "NEW",
      source: "DIRECT",
      ...over,
    },
  });
  orderIds.push(order.id);
  return order;
}

async function coupon(suffix: string, percent: number) {
  return prisma.coupon.create({
    data: {
      code: `${TAG}${suffix}`,
      discountType: "PERCENTAGE",
      discountValue: D(percent),
      maxUses: 5,
      expiresAt: new Date(Date.now() + 86_400_000),
    } as Prisma.CouponUncheckedCreateInput,
  });
}

beforeAll(async () => {
  const user = await prisma.user.create({
    data: { name: "اختبار الخصم الواحد", phone: `96478${TAG.slice(-8)}`, role: "PATIENT" },
  });
  patientId = user.id;
  // A 30% package that marks the lab «غير مشمول» and the x-ray «معلق».
  const plan = await prisma.healthPlan.findFirstOrThrow({ select: { id: true } });
  const membership = await prisma.membership.create({
    data: {
      userId: patientId,
      planId: plan.id,
      planName: TAG,
      discountPercent: D(30),
      pricePaid: D(0),
      status: "ACTIVE",
      startsAt: new Date(),
      expiresAt: new Date(Date.now() + 86_400_000),
      entitlements: {
        create: [
          { serviceType: "LAB_TEST", label: "التحاليل", state: "LOCKED" },
          { serviceType: "RADIOLOGY", label: "الأشعة", state: "SUSPENDED" },
          { serviceType: "TAXI", label: "التاكسي", state: "AVAILABLE" },
        ],
      },
    } as Prisma.MembershipUncheckedCreateInput,
  });
  membershipId = membership.id;
  // Providers in the programme, so the membership rate is in play for them.
  const live = { status: "ACTIVE", deletedAt: null, channels: { some: { channel: "DIRECT", status: "ACTIVE" } } } as const;
  labId = (await prisma.partner.findFirst({ where: { ...live, type: "LAB" }, select: { id: true } }))?.id ?? null;
  driverId = (await prisma.partner.findFirst({ where: { ...live, type: "DRIVER" }, select: { id: true } }))?.id ?? null;
  const o = await prisma.user.findFirst({ where: { role: "OPERATIONS", isActive: true, deletedAt: null } });
  if (o) ops = await signAccessToken({ sub: o.id, role: "OPERATIONS", partnerId: null, doctorProfileId: null });
});

afterAll(async () => {
  await prisma.couponRedemption.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.orderTimeline.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.coupon.deleteMany({ where: { code: { startsWith: TAG } } });
  await prisma.membershipEntitlement.deleteMany({ where: { membershipId } });
  await prisma.membership.deleteMany({ where: { id: membershipId } });
  await prisma.user.deleteMany({ where: { id: patientId } });
});

describe("1 — one discount, the largest", () => {
  it("takes the owner's example to 20,000, not 10,000", () => {
    const base = D(25000);
    const won = largestDiscount(
      { standing: D(2500), campaign: D(5000), membership: D(2500), coupon: D(5000) },
      base
    );
    expect(base.minus(won.amount).toString()).toBe("20000");
    // The coupon ties with the offer, and is the one kept unspent.
    expect(won.source).toBe("campaign");
  });

  it("is nothing when there is nothing, and never more than the price", () => {
    const none = { standing: D(0), campaign: D(0), membership: D(0), coupon: D(0) };
    expect(largestDiscount(none, D(1000))).toMatchObject({ source: null });
    expect(largestDiscount({ ...none, coupon: D(9000) }, D(1000)).amount.toString()).toBe("1000");
  });

  it("a smaller coupon is neither applied nor spent; a larger one replaces the membership", async () => {
    expect(driverId, "needs an active driver in the DIRECT storefront").not.toBeNull();
    const small = await coupon("S", 5);
    const large = await coupon("L", 50);

    const a = await makeOrder({ assignedDriverId: driverId });
    const first = await priceOrder({ orderId: a.id, couponCode: small.code });
    expect(first.quote.couponBeaten).toBe(true);
    expect(first.quote.appliedCoupon).toBeNull();
    expect(await prisma.couponRedemption.count({ where: { couponId: small.id } })).toBe(0);
    expect((await prisma.coupon.findUniqueOrThrow({ where: { id: small.id } })).usedCount).toBe(0);

    const b = await makeOrder({ assignedDriverId: driverId });
    const second = await priceOrder({ orderId: b.id, couponCode: large.code });
    expect(second.quote.appliedCoupon?.id).toBe(large.id);
    expect(second.quote.membershipDiscount.toString()).toBe("0");
    expect(second.quote.discountTotal.toString()).toBe(second.quote.couponDiscount.toString());
    expect((await prisma.coupon.findUniqueOrThrow({ where: { id: large.id } })).usedCount).toBe(1);
  });
});

describe("the contract's minimum price", () => {
  it("leaves a coupon unspent when it takes nothing off, and says what was really taken", async () => {
    const live = { status: "ACTIVE", deletedAt: null, contract: { is: { isActive: true, endDate: { gt: new Date() } } } } as const;
    const contract = await prisma.contract.findFirstOrThrow({
      where: { partner: { ...live, type: "DRIVER" } },
      select: { id: true, partnerId: true, minPrices: true },
    });
    const c = await coupon("F", 90);
    const free = await quoteService({ serviceType: "TAXI", partnerId: contract.partnerId });
    const floor = async (amount: Prisma.Decimal) =>
      prisma.contract.update({ where: { id: contract.id }, data: { minPrices: { TAXI: Number(amount) } } });
    try {
      await floor(free.subtotal);
      const whole = await makeOrder({ assignedDriverId: contract.partnerId });
      const none = await priceOrder({ orderId: whole.id, couponCode: c.code });
      expect(none.quote.totalAmount.toString()).toBe(free.subtotal.toString());
      expect(none.quote.appliedCoupon).toBeNull();
      expect(none.quote.minimumApplied).toBe(true);
      expect((await prisma.coupon.findUniqueOrThrow({ where: { id: c.id } })).usedCount).toBe(0);

      await floor(free.subtotal.minus(1000));
      const part = await makeOrder({ assignedDriverId: contract.partnerId });
      const some = await priceOrder({ orderId: part.id, couponCode: c.code });
      expect(some.quote.couponDiscount.toString()).toBe("1000");
      expect(some.quote.discountTotal.toString()).toBe("1000");
      expect((await prisma.coupon.findUniqueOrThrow({ where: { id: c.id } })).usedCount).toBe(1);
    } finally {
      await prisma.contract.update({ where: { id: contract.id }, data: { minPrices: contract.minPrices as Prisma.InputJsonValue } });
    }
  });
});

describe("2 — «غير مشمول» takes no membership discount", () => {
  it("zero on a locked service and the kinds under its line; «معلق» and the rest keep the rate", async () => {
    const rate = async (s: ServiceType) => (await membershipDiscountFor(patientId, s)).toString();
    expect(await rate("LAB_TEST")).toBe("0");
    expect(await rate("HOME_LAB_TEST")).toBe("0");
    expect(await rate("HOME_BLOOD_DRAW")).toBe("0");
    expect(await rate("RADIOLOGY")).toBe("30");
    expect(await rate("TAXI")).toBe("30");
  });

  it("a service's own line decides before the line it falls under", () => {
    const lines = [
      { serviceType: "LAB_TEST" as const, state: "LOCKED" },
      { serviceType: "HOME_LAB_TEST" as const, state: "AVAILABLE" },
    ];
    expect(isLockedFor(lines, "HOME_LAB_TEST")).toBe(false);
    expect(isLockedFor(lines, "HOME_BLOOD_DRAW")).toBe(true);
    expect(isLockedFor([{ serviceType: null, state: "LOCKED" }], "TAXI")).toBe(false);
  });

  it("reaches the price: a member's lab test shows no membership discount", async () => {
    expect(labId, "needs an active lab in the DIRECT storefront").not.toBeNull();
    const q = await quoteService({ serviceType: "LAB_TEST", partnerId: labId, userId: patientId });
    expect(q.membershipDiscount.toString()).toBe("0");
    expect(q.membershipPercent.toString()).toBe("0");
  });
});

describe("3 — «ذهاب وعودة» is twice the fare", () => {
  it("doubles the round trip only", async () => {
    const one = await quoteService({ serviceType: "TAXI", tripType: "ONE_WAY" });
    const back = await quoteService({ serviceType: "TAXI", tripType: "RETURN" });
    const round = await quoteService({ serviceType: "TAXI", tripType: "ROUND_TRIP" });
    expect(back.subtotal.toString()).toBe(one.subtotal.toString());
    expect(round.subtotal.toString()).toBe(one.subtotal.times(2).toString());
    // Not a taxi: a stray tripType changes nothing.
    const lab = await quoteService({ serviceType: "LAB_TEST" });
    const odd = await quoteService({ serviceType: "LAB_TEST", tripType: "ROUND_TRIP" });
    expect(odd.subtotal.toString()).toBe(lab.subtotal.toString());
  });

  it("follows the call centre's correction, through the real route, and keeps the coupon", async () => {
    expect(ops && driverId).toBeTruthy();
    const c = await coupon("T", 60);
    const order = await makeOrder({ assignedDriverId: driverId, tripType: "ONE_WAY" });
    const before = (await priceOrder({ orderId: order.id, couponCode: c.code })).order;

    const { PATCH } = await import("@/app/api/orders/[id]/route");
    const res = await PATCH(
      new NextRequest(`http://localhost/api/orders/${order.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", authorization: `Bearer ${ops}` },
        body: JSON.stringify({ tripType: "ROUND_TRIP", companionServices: "" }),
      }),
      { params: Promise.resolve({ id: order.id }) } as never
    );
    expect(res.status).toBe(200);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.subtotal!.toString()).toBe(before.subtotal!.times(2).toString());
    expect(after.totalAmount!.toString()).toBe(before.totalAmount!.times(2).toString());
    expect(await prisma.couponRedemption.count({ where: { orderId: order.id } })).toBe(1);
    expect((await prisma.coupon.findUniqueOrThrow({ where: { id: c.id } })).usedCount).toBe(1);
  });

  it("refuses the change once the trip is paid or under way, but still lets the address be corrected", async () => {
    const paid = await makeOrder({
      assignedDriverId: driverId,
      tripType: "ONE_WAY",
      totalAmount: D(7500),
      paymentStatus: "PAID",
    });
    await expect(updateTrip(paid.id, { tripType: "ROUND_TRIP" })).rejects.toBeInstanceOf(OrderError);
    expect((await updateTrip(paid.id, { destinationLandmark: "قرب الجسر" })).destinationLandmark).toBe("قرب الجسر");

    const moving = await makeOrder({ assignedDriverId: driverId, status: "IN_TRANSIT", totalAmount: D(7500) });
    await expect(updateTrip(moving.id, { tripType: "ROUND_TRIP" })).rejects.toBeInstanceOf(OrderError);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: moving.id } })).tripType).toBeNull();
  });

  it("re-pricing keeps the nurse companion the patient chose", async () => {
    const flag = await prisma.featureFlag.findUnique({ where: { key: "taxi.nursing_addon" } });
    const fee = flag?.isEnabled && flag.numericValue ? flag.numericValue : D(0);
    const plain = await makeOrder({ assignedDriverId: driverId });
    const nursed = await makeOrder({ assignedDriverId: driverId, companionServices: "مرافقة تمريضية" });
    const a = (await priceOrder({ orderId: plain.id })).order.totalAmount!;
    await priceOrder({ orderId: nursed.id });
    const b = (await priceOrder({ orderId: nursed.id })).order.totalAmount!;
    expect(b.minus(a).toString()).toBe(fee.toString());
  });
});
