import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import type { OrderStatus, ServiceType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { quoteService } from "@/server/services/pricing";
import { sellsIn } from "@/server/services/channel-pool";
import { sectionStarted } from "@/server/services/section-started";
import { GET as listBookings, POST as book } from "@/app/api/v1/me/bookings/route";
import { POST as cancel } from "@/app/api/v1/me/bookings/[id]/cancel/route";
import { POST as request } from "@/app/api/v1/me/requests/route";
import { GET as readMembership, POST as buy } from "@/app/api/v1/me/membership/route";
import { GET as readPrice } from "@/app/api/public/prices/route";
import { POST as bookVisit } from "@/app/api/appointments/route";
import { bookableDoctor } from "./helpers-slot";

/**
 * What the server refuses, and what it no longer refuses, when a patient books,
 * pays and cancels. Through the real handlers, with a patient of this file's
 * own; everything made here is removed.
 */

const TAG = `BG${Date.now().toString(36)}`.toUpperCase();
const DAY = 86_400_000;
let userId = "";
let bearer = "";
let staff = "";
let gov = "";
const partner = {} as Record<"LAB" | "RADIOLOGY" | "PHARMACY" | "DRIVER" | "NURSE", string>;
const appointmentIds: string[] = [];
const campaignIds: string[] = [];
let planId = "";

const req = (path: string, method = "GET", body?: unknown, token = bearer) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const read = async (res: Response) => {
  const json = await res.json();
  return { status: res.status, data: json.data, message: json.error as string, fields: (json.details ?? []).map((d: { field: string }) => d.field) as string[] };
};
const none = undefined as never;
const post = async (body: Record<string, unknown>) => read(await book(req("/api/v1/me/bookings", "POST", body), none));
const ask = async (body: Record<string, unknown>) => read(await request(req("/api/v1/me/requests", "POST", body), none));
const price = async (query: Record<string, string>, token = bearer) =>
  read(await readPrice(req(`/api/public/prices?${new URLSearchParams(query)}`, "GET", undefined, token), none));
const stop = async (id: string) =>
  read(await cancel(req(`/api/v1/me/bookings/${id}/cancel`, "POST", {}), { params: Promise.resolve({ id }) }));
const card = async (id: string) => {
  const { data } = await read(await listBookings(req("/api/v1/me/bookings"), none));
  return (data.upcoming as { id: string; status: string; statusLabel: string; canCancel: boolean }[]).find((c) => c.id === id)!;
};
const orders = () => prisma.order.count({ where: { patientId: userId } });

let serial = 0;
const makeOrder = (serviceType: ServiceType, slot: Record<string, string>, status: OrderStatus = "ASSIGNED") =>
  prisma.order.create({
    data: { orderNumber: `${TAG}-${++serial}`, patientId: userId, patientName: "مريض الحجز", patientPhone: "", serviceType, source: "DIRECT", status, ...slot },
  });
const press = (partnerId: string, orderId: string, stamps: Record<string, Date>) =>
  prisma.incomingWork.create({ data: { partnerId, sourceType: "order", sourceId: orderId, ...stamps } });

const coupon = (code: string, extra: Record<string, unknown> = {}) =>
  prisma.coupon.create({
    data: { code: `${TAG}${code}`, discountType: "PERCENTAGE", discountValue: 90, expiresAt: new Date(Date.now() + DAY), ...extra },
  });

beforeAll(async () => {
  gov = (await prisma.governorate.findFirstOrThrow({ orderBy: { name: "asc" }, select: { id: true } })).id;
  // No saved place: what a request leaves out, nothing fills in.
  const user = await prisma.user.create({ data: { role: "PATIENT", name: "مريض الحجز", phone: `+96477${String(Date.now()).slice(-8)}` } });
  userId = user.id;
  await prisma.patientWallet.create({ data: { userId, balance: 1_000_000 } });
  bearer = await signAccessToken({ sub: userId, role: "PATIENT", partnerId: null, doctorProfileId: null });
  const ops = await prisma.user.findFirstOrThrow({ where: { role: "OPERATIONS", isActive: true, deletedAt: null }, orderBy: { id: "asc" } });
  staff = await signAccessToken({ sub: ops.id, role: "OPERATIONS", partnerId: null, doctorProfileId: null });

  const sold = { LAB: "LAB_TEST", RADIOLOGY: "RADIOLOGY", PHARMACY: "MEDICINE_DELIVERY", DRIVER: "TAXI", NURSE: "NURSING" } as const;
  for (const [type, serviceType] of Object.entries(sold) as [keyof typeof sold, ServiceType][]) {
    const row = await prisma.partner.findFirstOrThrow({
      where: {
        type, status: "ACTIVE", deletedAt: null, AND: [sellsIn("DIRECT")],
        ...(type === "PHARMACY" ? {} : { serviceConfigs: { some: { serviceType, status: { in: ["ACTIVE", "REACTIVATED"] } } } }),
      },
      orderBy: { id: "asc" },
      select: { id: true },
    });
    partner[type] = row.id;
  }
  planId = (await prisma.healthPlan.create({ data: { code: TAG, name: "باقة اختبار", price: 5_000, durationDays: 1 } })).id;
});

afterAll(async () => {
  const mine = await prisma.order.findMany({ where: { patientId: userId }, select: { id: true } });
  const ids = mine.map((o) => o.id);
  await prisma.appointment.deleteMany({ where: { OR: [{ id: { in: appointmentIds } }, { patientId: userId }] } });
  await prisma.labSample.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.radiologyRequest.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.prescription.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.incomingWork.deleteMany({ where: { sourceId: { in: ids } } });
  await prisma.couponRedemption.deleteMany({ where: { userId } });
  await prisma.patientTransaction.deleteMany({ where: { wallet: { userId } } });
  await prisma.orderTimeline.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.order.deleteMany({ where: { id: { in: ids } } });
  await prisma.membership.deleteMany({ where: { userId } });
  await prisma.healthPlan.deleteMany({ where: { id: planId } });
  await prisma.coupon.deleteMany({ where: { code: { startsWith: TAG } } });
  await prisma.campaign.deleteMany({ where: { id: { in: campaignIds } } });
  await prisma.activityLog.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
});

describe("cancelling an order a section has begun on", () => {
  const refused = async (id: string, label: string) => {
    expect(await card(id)).toMatchObject({ statusLabel: label, canCancel: false });
    const res = await stop(id);
    expect(res.status).toBe(422);
    expect(res.message).toContain("بدأ تنفيذ الطلب");
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).not.toBe("CANCELLED");
  };

  it("is refused once the lab pressed «استلمت», and the code stays the order's", async () => {
    const o = await makeOrder("LAB_TEST", { assignedLabId: partner.LAB });
    const before = await card(o.id);
    expect(before.canCancel).toBe(true);
    await press(partner.LAB, o.id, { receivedAt: new Date() });
    await refused(o.id, "قيد العمل لدى المختبر");
    expect((await card(o.id)).status).toBe(before.status);
  });

  it("is refused for a sample registered without a press, and says when the result is here", async () => {
    const o = await makeOrder("LAB_TEST", { assignedLabId: partner.LAB });
    const s = await prisma.labSample.create({ data: { orderId: o.id, labId: partner.LAB, sampleType: "دم" } });
    await refused(o.id, "قيد العمل لدى المختبر");
    await prisma.labSample.update({ where: { id: s.id }, data: { status: "sent_to_doctor" } });
    await refused(o.id, "أُرسلت النتيجة إلى طبيبك");
    await prisma.labSample.update({ where: { id: s.id }, data: { status: "sent_to_patient" } });
    await refused(o.id, "وصلت النتيجة");
  });

  it("is refused for a study, and for a prescription the pharmacy made ready", async () => {
    const study = await makeOrder("RADIOLOGY", { assignedRadiologyId: partner.RADIOLOGY });
    await prisma.radiologyRequest.create({ data: { orderId: study.id, centerId: partner.RADIOLOGY, requestType: "أشعة صدر", status: "sent_to_doctor" } });
    await refused(study.id, "وصلت النتيجة");

    const drugs = await makeOrder("MEDICINE_DELIVERY", { assignedPharmacyId: partner.PHARMACY }, "NEW");
    const doctor = await prisma.doctorProfile.findFirstOrThrow({ orderBy: { id: "asc" }, select: { id: true } });
    await prisma.prescription.create({
      data: { orderId: drugs.id, doctorId: doctor.id, patientId: userId, pharmacyId: partner.PHARMACY, status: "ready", medications: [] },
    });
    await refused(drugs.id, "أدويتك جاهزة لدى الصيدلية");
  });

  it("still works before the section begins, after it declines, and after a nurse's «موافق»", async () => {
    const untouched = await makeOrder("LAB_TEST", { assignedLabId: partner.LAB });
    const declined = await makeOrder("LAB_TEST", { assignedLabId: partner.LAB });
    await press(partner.LAB, declined.id, { receivedAt: new Date(), rejectedAt: new Date() });
    const visit = await makeOrder("NURSING", { assignedNurseId: partner.NURSE });
    await press(partner.NURSE, visit.id, { receivedAt: new Date() });
    const removed = await makeOrder("LAB_TEST", { assignedLabId: partner.LAB });
    await prisma.labSample.create({ data: { orderId: removed.id, labId: partner.LAB, sampleType: "دم", deletedAt: new Date() } });

    const started = await sectionStarted([untouched.id, declined.id, visit.id, removed.id]);
    expect([...started]).toEqual([]);
    for (const o of [untouched, declined, visit, removed]) expect((await stop(o.id)).status).toBe(200);
  });
});

describe("a coupon on a booking", () => {
  const lab = () => ({ serviceType: "LAB_TEST", providerId: partner.LAB, source: "DIRECT" });
  const query = () => ({ service: "LAB_TEST", channel: "DIRECT", partnerId: partner.LAB });

  it("mistyped or ended, is refused under its own field and nothing is made", async () => {
    await coupon("OLD", { expiresAt: new Date(Date.now() - DAY) });
    const before = await orders();
    for (const couponCode of [`${TAG}NOPE`, `${TAG}OLD`]) {
      const res = await post({ ...lab(), couponCode });
      expect(res.status).toBe(422);
      expect(res.fields).toEqual(["couponCode"]);
      const shown = await price({ ...query(), couponCode });
      expect(shown.status).toBe(422);
      expect(shown.message).toBe(res.message);
    }
    expect(await orders()).toBe(before);
  });

  it("shows the price it gives, books at it, and is one use", async () => {
    const c = await coupon("GOOD");
    const plain = await price(query());
    const shown = await price({ ...query(), couponCode: c.code });
    expect(plain.data.couponApplied).toBeNull();
    expect(shown.data.couponApplied).toBe(true);
    expect(shown.data.price).toBeLessThan(plain.data.price);
    expect((await prisma.coupon.findUniqueOrThrow({ where: { id: c.id } })).usedCount).toBe(0);

    const booked = await post({ ...lab(), couponCode: c.code, acceptedPrice: shown.data.price });
    expect(booked.status).toBe(201);
    expect(Number(booked.data.totalAmount)).toBe(shown.data.price);
    expect((await post({ ...lab(), couponCode: c.code })).fields).toEqual(["couponCode"]);
  });

  it("is not looked up for a visitor who is not signed in", async () => {
    const res = await price({ ...query(), couponCode: `${TAG}GOOD` }, "");
    expect(res.status).toBe(422);
    expect(res.fields).toEqual(["couponCode"]);
  });
});

describe("the price the patient agreed to", () => {
  it("is refused with 409 when it is not today's, and nothing is made", async () => {
    const { totalAmount } = await quoteService({ serviceType: "LAB_TEST", source: "DIRECT", partnerId: partner.LAB, userId });
    const body = { serviceType: "LAB_TEST", providerId: partner.LAB, source: "DIRECT" };
    const before = await orders();
    expect((await post({ ...body, acceptedPrice: Number(totalAmount) - 1 })).status).toBe(409);
    expect(await orders()).toBe(before);
    expect((await post({ ...body, acceptedPrice: Number(totalAmount) })).status).toBe(201);
    // An app that does not send it books as before.
    expect((await post(body)).status).toBe(201);
  });
});

describe("where a job is to be done", () => {
  const taxi = () => ({
    serviceType: "TAXI", providerId: partner.DRIVER, source: "DIRECT", governorateId: gov, area: "المنصور", address: "قرب الجسر",
    destinationGovernorateId: gov, destinationArea: "الكاظمية", tripType: "ONE_WAY",
  });

  it("is asked of a taxi: both ends, and how many ride in a bus", async () => {
    const bare = await post({ serviceType: "TAXI", providerId: partner.DRIVER, source: "DIRECT" });
    expect(bare.status).toBe(422);
    expect(bare.fields).toEqual(["governorateId", "address", "destinationGovernorateId", "destinationArea"]);
    const bus = await post({ ...taxi(), intake: { vehicleType: "باص" } });
    expect(bus.fields).toEqual(["intake.passengerCount"]);
    expect((await post(taxi())).status).toBe(201);
  });

  it("is asked of a nurse's visit, on both of the patient's routes", async () => {
    const home = await post({ serviceType: "NURSING", providerId: partner.NURSE, source: "DIRECT" });
    expect(home.status).toBe(422);
    expect(home.fields).toEqual(["governorateId", "area", "address"]);
    for (const serviceType of ["HOME_VISIT", "NURSING", "PHYSIOTHERAPY", "HOME_BLOOD_DRAW"]) {
      expect((await ask({ serviceType })).fields).toEqual(["governorateId", "area", "address"]);
    }
    expect((await ask({ serviceType: "SURGERY" })).fields).toEqual(["governorateId", "area"]);
    // The doctor drawer hands a consultation over with no place at all.
    expect((await ask({ serviceType: "ONLINE_CONSULT" })).status).toBe(201);
    expect((await ask({ serviceType: "NURSING", governorateId: gov, area: "المنصور", address: "محلة 10" })).status).toBe(201);
  });

  it("carries a nurse only while the owner offers one, and at the price shown", async () => {
    const key = "taxi.nursing_addon";
    const flag = await prisma.featureFlag.findUnique({ where: { key } });
    try {
      await prisma.featureFlag.upsert({ where: { key }, create: { key, label: "مرافقة تمريضية", isEnabled: false }, update: { isEnabled: false } });
      const before = await orders();
      const off = await post({ ...taxi(), companionServices: "مرافقة تمريضية" });
      expect(off.status).toBe(422);
      expect(off.fields).toEqual(["companionServices"]);
      expect(await orders()).toBe(before);

      await prisma.featureFlag.update({ where: { key }, data: { isEnabled: true } });
      const fare = (await price({ service: "TAXI", channel: "DIRECT", partnerId: partner.DRIVER })).data.price as number;
      expect((await post({ ...taxi(), companionServices: "مرافقة تمريضية", acceptedPrice: fare })).status).toBe(409);
    } finally {
      if (flag) await prisma.featureFlag.update({ where: { key }, data: { isEnabled: flag.isEnabled } });
      else await prisma.featureFlag.delete({ where: { key } });
    }
  });
});

describe("the price endpoint", () => {
  it("answers unavailable for a provider who does not sell in that storefront", async () => {
    const channel = await prisma.partnerChannel.findUnique({ where: { partnerId_channel: { partnerId: partner.LAB, channel: "DIRECT" } } });
    const query = { service: "LAB_TEST", channel: "DIRECT", partnerId: partner.LAB };
    expect((await price(query)).data.available).toBe(true);
    try {
      await prisma.partnerChannel.update({ where: { id: channel!.id }, data: { status: "SUSPENDED" } });
      expect((await price(query)).data.available).toBe(false);
    } finally {
      await prisma.partnerChannel.update({ where: { id: channel!.id }, data: { status: channel!.status } });
    }
  });
});

describe("a doctor's visit", () => {
  it("an offer made free is booked with nothing to agree to; a paid one still asks", async () => {
    const slot = await bookableDoctor("IN_PERSON");
    if (!slot) return console.warn("SKIP: no doctor with free hours");
    const body = { doctorId: slot.doctorId, type: "IN_PERSON", source: "DIRECT", date: slot.date };
    const asked = await read(await bookVisit(req("/api/appointments", "POST", { ...body, time: slot.times[0] }), none));
    expect(asked.status).toBe(422);

    const c = await prisma.campaign.create({
      data: {
        name: `${TAG} مجاني`, discountType: "PERCENTAGE", discountValue: 100, partnerId: slot.partnerId,
        targetServices: ["IN_PERSON_CONSULT"], startDate: new Date(Date.now() - DAY), endDate: new Date(Date.now() + DAY),
      },
    });
    campaignIds.push(c.id);
    // A contract with a minimum never goes below it: this one has none for now.
    const contract = await prisma.contract.findUnique({ where: { partnerId: slot.partnerId }, select: { isActive: true } });
    let free;
    try {
      await prisma.contract.updateMany({ where: { partnerId: slot.partnerId }, data: { isActive: false } });
      free = await read(await bookVisit(req("/api/appointments", "POST", { ...body, time: slot.times[0] }), none));
    } finally {
      await prisma.contract.updateMany({ where: { partnerId: slot.partnerId }, data: { isActive: contract?.isActive } });
    }
    expect(free.status).toBe(201);
    appointmentIds.push(free.data.id);
    const row = await prisma.appointment.findUniqueOrThrow({ where: { id: free.data.id } });
    expect(Number(row.price)).toBe(0);
    expect(row.feeAcceptedAt).toBeNull();
  });

  it("is not filed by staff under a complex that does not exist", async () => {
    const slot = await bookableDoctor("IN_PERSON");
    if (!slot) return console.warn("SKIP: no doctor with free hours");
    const res = await read(
      await bookVisit(
        req("/api/appointments", "POST", { doctorId: slot.doctorId, patientId: userId, type: "IN_PERSON", date: slot.date, time: slot.times[1], complexId: "nope" }, staff),
        none
      )
    );
    if (res.data?.id) appointmentIds.push(res.data.id);
    expect(res.status).toBe(422);
    expect(res.fields).toEqual(["complexId"]);
  });
});

describe("buying a membership", () => {
  const purchase = async (body: Record<string, unknown>) => read(await buy(req("/api/v1/me/membership", "POST", body), none));
  const balance = async () => Number((await prisma.patientWallet.findUniqueOrThrow({ where: { userId } })).balance);
  const until = async () => (await read(await readMembership(req("/api/v1/me/membership"), none))).data.expiresAt as string;

  it("is refused at a price that has moved", async () => {
    const before = await balance();
    expect((await purchase({ planId, acceptedPrice: 4_000 })).status).toBe(409);
    expect(await balance()).toBe(before);
  });

  it("sent again with the same key takes the money once, and a new key renews", async () => {
    const before = await balance();
    const key = crypto.randomUUID();
    const [first, twin] = await Promise.all([purchase({ planId, acceptedPrice: 5_000, key }), purchase({ planId, acceptedPrice: 5_000, key })]);
    expect([first.status, twin.status].every((s) => s < 300)).toBe(true);
    const end = await until();
    expect(await balance()).toBe(before - 5_000);

    // A retry after the price moved is still the purchase already made.
    await prisma.healthPlan.update({ where: { id: planId }, data: { price: 6_000 } });
    const late = await purchase({ planId, acceptedPrice: 5_000, key });
    await prisma.healthPlan.update({ where: { id: planId }, data: { price: 5_000 } });
    expect(late.status).toBeLessThan(300);
    expect(late.data.renewed).toBe(first.data.renewed);
    expect(await balance()).toBe(before - 5_000);
    expect(await until()).toBe(end);

    const renewed = await purchase({ planId, key: crypto.randomUUID() });
    expect(renewed.data.renewed).toBe(true);
    expect(await balance()).toBe(before - 10_000);
    expect(Date.parse(await until()) - Date.parse(end)).toBe(DAY);
  });

  it("refuses a key that paid for something else", async () => {
    const wallet = await prisma.patientWallet.findUniqueOrThrow({ where: { userId } });
    const other = await prisma.patientTransaction.create({
      data: { id: crypto.randomUUID(), walletId: wallet.id, amount: 1, type: "CREDIT", reason: "TOPUP" },
    });
    const before = await balance();
    expect((await purchase({ planId, key: other.id })).status).toBe(409);
    expect(await balance()).toBe(before);
  });
});
