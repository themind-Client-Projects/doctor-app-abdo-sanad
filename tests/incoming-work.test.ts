import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * جدول العمل الوارد — owner's answers #9–#16, through the real handlers.
 *
 * Runs against the dev database on rows it creates and removes itself. Each
 * block pins one sentence of the owner's: the forced order, reject-then-back-
 * to-whoever-routed-it, the five-minute undo that only the admin outlives, and
 * the archive tab that keeps sent and rejected work on record.
 */

type Who = { userId: string; partnerId: string | null; token: string };

const started = new Date();
const orderIds: string[] = [];
const prescriptionIds: string[] = [];
const referralIds: string[] = [];

let lab: Who | null = null;
let pharmacy: Who | null = null;
let admin: Who | null = null;
let otherLab: Who | null = null;
let doctor: { userId: string; profileId: string; partnerId: string | null } | null = null;
let patientId: string | null = null;

async function who(where: object): Promise<Who | null> {
  const u = await prisma.user.findFirst({
    where: { deletedAt: null, isActive: true, ...where } as never,
    select: { id: true, role: true, partner: { select: { id: true } }, doctorProfile: { select: { id: true } } },
  });
  if (!u) return null;
  return {
    userId: u.id,
    partnerId: u.partner?.id ?? null,
    token: await signAccessToken({
      sub: u.id,
      role: u.role,
      partnerId: u.partner?.id ?? null,
      doctorProfileId: u.doctorProfile?.id ?? null,
    }),
  };
}

function req(url: string, bearer: string, body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

type Row = {
  sourceType: string;
  sourceId: string;
  stage: string;
  next: string | null;
  canReject: boolean;
  amount: number | null;
  sender: { kind: string; label: string; name: string | null };
  receivedAt: string | null;
  rejectReason: string | null;
  undo: { allowed: boolean };
};

async function list(bearer: string, tab: "current" | "archive" = "current"): Promise<Row[]> {
  const { GET } = await import("@/app/api/incoming/route");
  const res = await GET(req(`/api/incoming?tab=${tab}`, bearer), {} as never);
  expect(res.status).toBe(200);
  return (await res.json()).data;
}

async function press(bearer: string, source: string, id: string, body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/incoming/[source]/[id]/route");
  return POST(req(`/api/incoming/${source}/${id}`, bearer, body), {
    params: Promise.resolve({ source, id }),
  } as never);
}

/** The section's other screen moves the same work: «الوصفات», «الإحالات». */
async function elsewhere(bearer: string, screen: "prescriptions" | "referrals", id: string, body: Record<string, unknown>) {
  const { PATCH } = screen === "prescriptions"
    ? await import("@/app/api/prescriptions/[id]/route")
    : await import("@/app/api/referrals/[id]/route");
  const request = new NextRequest(`http://localhost/api/${screen}/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  });
  return PATCH(request, { params: Promise.resolve({ id }) } as never);
}

const find = (rows: Row[], id: string) => rows.find((r) => r.sourceId === id);

async function makeOrder(extra: Record<string, unknown> = {}) {
  const o = await prisma.order.create({
    data: {
      orderNumber: `TEST-IN-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      patientId: patientId ?? "test-patient",
      patientName: "اختبار الوارد",
      patientPhone: "9647700000001",
      serviceType: "HOME_LAB_TEST",
      status: "ASSIGNED",
      source: "DIRECT",
      area: "المنصور",
      address: "زقاق 3",
      totalAmount: 25000,
      assignedLabId: lab!.partnerId,
      ...extra,
    } as never,
  });
  orderIds.push(o.id);
  return o;
}

async function makePrescription(extra: Record<string, unknown> = {}) {
  const p = await prisma.prescription.create({
    data: {
      doctorId: doctor!.profileId,
      patientId: patientId!,
      pharmacyId: pharmacy!.partnerId,
      medications: [{ name: "باراسيتامول", form: "حبوب", dose: "500mg", route: "فموي", duration: "3 أيام" }],
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
      ...extra,
    } as never,
  });
  prescriptionIds.push(p.id);
  return p;
}

beforeAll(async () => {
  lab = await who({ role: "LAB", partner: { isNot: null } });
  pharmacy = await who({ role: "PHARMACY", partner: { isNot: null } });
  admin = await who({ role: "SUPER_ADMIN" });
  otherLab = lab?.partnerId
    ? await who({ role: "LAB", partner: { is: { id: { not: lab.partnerId } } } })
    : null;
  const d = await prisma.doctorProfile.findFirst({
    where: { user: { deletedAt: null, isActive: true } },
    select: { id: true, userId: true, user: { select: { partner: { select: { id: true } } } } },
  });
  doctor = d ? { userId: d.userId, profileId: d.id, partnerId: d.user.partner?.id ?? null } : null;
  const p = await prisma.user.findFirst({ where: { role: "PATIENT", deletedAt: null }, select: { id: true } });
  patientId = p?.id ?? null;
});

afterAll(async () => {
  // #28 — the orders the lab's referrals opened, with what settling them wrote.
  const billed = (
    await prisma.complexReferral.findMany({ where: { id: { in: referralIds } }, select: { orderId: true } })
  )
    .map((r) => r.orderId)
    .filter((x): x is string => Boolean(x));
  if (billed.length) {
    // What the patient was told of them, by the order's own number.
    for (const o of await prisma.order.findMany({ where: { id: { in: billed } }, select: { orderNumber: true } })) {
      await prisma.notification.deleteMany({ where: { createdAt: { gte: started }, body: { contains: o.orderNumber } } });
    }
    const touched = await prisma.transaction.findMany({
      where: { orderId: { in: billed } },
      select: { walletId: true },
      distinct: ["walletId"],
    });
    const settlements = await prisma.orderSettlement.findMany({ where: { orderId: { in: billed } }, select: { id: true } });
    await prisma.settlementShare.deleteMany({ where: { settlementId: { in: settlements.map((x) => x.id) } } });
    await prisma.orderSettlement.deleteMany({ where: { orderId: { in: billed } } });
    await prisma.transaction.deleteMany({ where: { orderId: { in: billed } } });
    await prisma.debt.deleteMany({ where: { orderId: { in: billed } } });
    await prisma.complexReferral.updateMany({ where: { orderId: { in: billed } }, data: { orderId: null } });
    await prisma.orderTimeline.deleteMany({ where: { orderId: { in: billed } } });
    await prisma.order.deleteMany({ where: { id: { in: billed } } });
    for (const { walletId } of touched) {
      const [c, d] = await Promise.all([
        prisma.transaction.aggregate({ where: { walletId, type: "CREDIT" }, _sum: { amount: true } }),
        prisma.transaction.aggregate({ where: { walletId, type: "DEBIT" }, _sum: { amount: true } }),
      ]);
      await prisma.wallet.update({
        where: { id: walletId },
        data: { balance: new Prisma.Decimal(c._sum.amount ?? 0).minus(new Prisma.Decimal(d._sum.amount ?? 0)) },
      });
    }
  }
  const ids = [...orderIds, ...prescriptionIds, ...referralIds];
  await prisma.incomingWork.deleteMany({ where: { sourceId: { in: ids } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.prescription.deleteMany({ where: { id: { in: prescriptionIds } } });
  await prisma.complexReferral.deleteMany({ where: { id: { in: referralIds } } });
  // The notices these presses wrote to the doctor's الإشعارات feed.
  await prisma.notification.deleteMany({
    where: {
      createdAt: { gte: started },
      type: { in: ["prescription_update", "referral_update"] },
      body: { contains: "اختبار" },
    },
  });
  if (doctor) {
    await prisma.notification.deleteMany({
      where: { userId: doctor.userId, createdAt: { gte: started }, title: "رُفضت وصفة" },
    });
  }
});

describe("an order assigned to a lab (#9–#14)", () => {
  it("arrives as «جديد», priced, with «استلمت» and «رفض» on it", async () => {
    if (!lab?.partnerId) return console.warn("SKIP: no LAB partner");
    const o = await makeOrder();
    const row = find(await list(lab.token), o.id);
    expect(row).toBeDefined();
    expect(row!.stage).toBe("new");
    expect(row!.next).toBe("receive");
    expect(row!.canReject).toBe(true);
    // #14 — the amount shows from the moment the work arrives.
    expect(row!.amount).toBe(25000);
    // #12 — no referrer and no recorded author: the patient raised it.
    expect(row!.sender.kind).toBe("patient");
  });

  it("writes one receipt when two staff press «استلمت» together", async () => {
    if (!lab?.partnerId) return console.warn("SKIP: no LAB partner");
    const o = await makeOrder();
    const codes = await Promise.all([1, 2, 3].map(() => press(lab!.token, "order", o.id, { action: "receive" })));
    expect(codes.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await prisma.incomingWork.count({ where: { sourceId: o.id } })).toBe(1);
  });

  it("stops while the call centre holds it", async () => {
    if (!lab?.partnerId) return console.warn("SKIP: no LAB partner");
    const o = await makeOrder({ status: "DELAYED" });
    expect((await press(lab.token, "order", o.id, { action: "receive" })).status).toBe(409);
    expect(await prisma.incomingWork.count({ where: { sourceId: o.id } })).toBe(0);
  });

  it("does not leave the table while its sample still waits", async () => {
    if (!lab?.partnerId) return console.warn("SKIP: no LAB partner");
    const o = await makeOrder();
    const s = await prisma.labSample.create({ data: { labId: lab.partnerId, orderId: o.id, sampleType: "CBC" } });
    await press(lab.token, "order", o.id, { action: "receive" });
    await press(lab.token, "order", o.id, { action: "prepare" });
    const early = (await press(lab.token, "order", o.id, { action: "send" })).status;
    await prisma.labSample.update({ where: { id: s.id }, data: { status: "sent_to_patient" } });
    const after = (await press(lab.token, "order", o.id, { action: "send" })).status;
    await prisma.labSample.delete({ where: { id: s.id } });
    expect([early, after]).toEqual([422, 200]);
  });

  it("names the call-centre employee who created the order (#12)", async () => {
    if (!lab?.partnerId || !admin) return console.warn("SKIP: no LAB partner or admin");
    const o = await makeOrder({
      timeline: { create: { step: 1, title: "تم إنشاء الطلب", completedAt: new Date(), completedBy: admin.userId } },
    });
    const row = find(await list(lab.token), o.id)!;
    expect(row.sender.kind).toBe("call_centre");
    expect(row.sender.label).toBe("مركز الاتصال");
  });

  it("refuses «جهزت» before «استلمت» — the order is forced (#11)", async () => {
    if (!lab?.partnerId) return console.warn("SKIP: no LAB partner");
    const o = await makeOrder();
    const res = await press(lab.token, "order", o.id, { action: "prepare" });
    expect(res.status).toBe(409);
    expect(await prisma.incomingWork.count({ where: { sourceId: o.id } })).toBe(0);
  });

  it("stamps each press once, and a double tap is a 409, not a second stamp", async () => {
    if (!lab?.partnerId) return console.warn("SKIP: no LAB partner");
    const o = await makeOrder();
    expect((await press(lab.token, "order", o.id, { action: "receive" })).status).toBe(200);
    expect((await press(lab.token, "order", o.id, { action: "receive" })).status).toBe(409);

    const row = find(await list(lab.token), o.id)!;
    expect(row.stage).toBe("received");
    expect(row.receivedAt).not.toBeNull();
    expect(row.canReject).toBe(false);
    expect(row.undo.allowed).toBe(true);
  });

  it("lets the section undo one step inside five minutes, and not after (#11)", async () => {
    if (!lab?.partnerId) return console.warn("SKIP: no LAB partner");
    const o = await makeOrder();
    await press(lab.token, "order", o.id, { action: "receive" });
    expect((await press(lab.token, "order", o.id, { action: "undo" })).status).toBe(200);
    expect(find(await list(lab.token), o.id)!.stage).toBe("new");
    // «جديد» is the absence of a row — none is left behind with empty stamps.
    expect(await prisma.incomingWork.count({ where: { sourceId: o.id } })).toBe(0);

    await press(lab.token, "order", o.id, { action: "receive" });
    // Six minutes ago, as far as the record is concerned.
    await prisma.incomingWork.updateMany({
      where: { sourceId: o.id, rejectedAt: null },
      data: { receivedAt: new Date(Date.now() - 6 * 60_000) },
    });
    expect((await press(lab.token, "order", o.id, { action: "undo" })).status).toBe(403);
  });

  it("moves sent work to the archive; only the admin can take «أرسلت» back (#11, #16)", async () => {
    if (!lab?.partnerId || !admin) return console.warn("SKIP: no LAB partner or admin");
    // A blood draw: a booked test would first need its result.
    const o = await makeOrder({ serviceType: "HOME_BLOOD_DRAW" });
    for (const action of ["receive", "prepare", "send"]) {
      expect((await press(lab.token, "order", o.id, { action })).status).toBe(200);
    }
    expect(find(await list(lab.token), o.id)).toBeUndefined();
    expect(find(await list(lab.token, "archive"), o.id)!.stage).toBe("sent");

    // «أرسلت» does not complete the order — completion and settlement stay
    // with operations.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("ASSIGNED");

    expect((await press(lab.token, "order", o.id, { action: "undo" })).status).toBe(403);
    // The admin must say which section's row it means.
    expect((await press(admin.token, "order", o.id, { action: "undo" })).status).toBe(400);
    expect(
      (await press(admin.token, "order", o.id, { action: "undo", partnerId: lab.partnerId })).status
    ).toBe(200);
    expect(find(await list(lab.token), o.id)!.stage).toBe("prepared");
    // And the admin can only undo — never press on a section's behalf.
    expect(
      (await press(admin.token, "order", o.id, { action: "send", partnerId: lab.partnerId })).status
    ).toBe(403);
  });

  it("returns a rejected order to the call centre, with its reason on record (#15)", async () => {
    if (!lab?.partnerId) return console.warn("SKIP: no LAB partner");
    const o = await makeOrder();
    expect((await press(lab.token, "order", o.id, { action: "reject" })).status).toBe(400);
    expect((await press(lab.token, "order", o.id, { action: "reject", reason: "other" })).status).toBe(400);
    expect((await press(lab.token, "order", o.id, { action: "reject", reason: "busy" })).status).toBe(200);

    const after = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(after.assignedLabId).toBeNull();
    // Nobody else holds a part of it, so it is back awaiting a provider.
    expect(after.status).toBe("ACCEPTED");

    expect(find(await list(lab.token), o.id)).toBeUndefined();
    const archived = find(await list(lab.token, "archive"), o.id)!;
    expect(archived.stage).toBe("rejected");
    expect(archived.rejectReason).toContain("مشغول");
  });

  it("refuses to reject work already received (#15)", async () => {
    if (!lab?.partnerId) return console.warn("SKIP: no LAB partner");
    const o = await makeOrder();
    await press(lab.token, "order", o.id, { action: "receive" });
    expect((await press(lab.token, "order", o.id, { action: "reject", reason: "busy" })).status).toBe(409);
  });

  it("is invisible and untouchable to another lab", async () => {
    if (!lab?.partnerId || !otherLab?.partnerId) return console.warn("SKIP: needs two labs");
    const o = await makeOrder();
    expect(find(await list(otherLab.token), o.id)).toBeUndefined();
    expect((await press(otherLab.token, "order", o.id, { action: "receive" })).status).toBe(404);
  });
});

describe("a prescription sent to a pharmacy", () => {
  it("moves the prescription itself with each press, and dispenses on «أرسلت»", async () => {
    if (!pharmacy?.partnerId || !doctor || !patientId) return console.warn("SKIP: fixtures missing");
    const p = await makePrescription();
    const row = find(await list(pharmacy.token), p.id)!;
    expect(row.stage).toBe("new");
    // No price on a prescription — «—», never a made-up zero.
    expect(row.amount).toBeNull();

    await press(pharmacy.token, "prescription", p.id, { action: "receive" });
    expect((await prisma.prescription.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("preparing");
    await press(pharmacy.token, "prescription", p.id, { action: "prepare" });
    // The same signature the الوصفات screen asks for.
    expect((await press(pharmacy.token, "prescription", p.id, { action: "send" })).status).toBe(422);
    await press(pharmacy.token, "prescription", p.id, { action: "send", pharmacistName: "صيدلي الاختبار" });
    const done = await prisma.prescription.findUniqueOrThrow({ where: { id: p.id } });
    expect(done.status).toBe("delivered");
    expect(done.dispensedAt).not.toBeNull();
    expect(done.dispensedById).toBe(pharmacy.userId);
    expect(done.pharmacistName).toBe("صيدلي الاختبار");
  });

  it("keeps the time of a step taken on «الوصفات», on one line (#10)", async () => {
    if (!pharmacy?.partnerId || !doctor || !patientId) return console.warn("SKIP: fixtures missing");
    const p = await makePrescription();
    expect((await elsewhere(pharmacy.token, "prescriptions", p.id, { status: "preparing" })).status).toBe(200);
    const row = find(await list(pharmacy.token), p.id)!;
    expect([row.stage, row.next, row.undo.allowed]).toEqual(["received", "prepare", true]);
    expect(row.receivedAt).not.toBeNull();
    // The table carries on from there, and takes back what the other screen did.
    expect((await press(pharmacy.token, "prescription", p.id, { action: "prepare" })).status).toBe(200);
    expect((await press(pharmacy.token, "prescription", p.id, { action: "undo" })).status).toBe(200);
    expect((await elsewhere(pharmacy.token, "prescriptions", p.id, { status: "ready" })).status).toBe(200);
    expect(
      (await elsewhere(pharmacy.token, "prescriptions", p.id, { status: "delivered", pharmacistName: "صيدلي الاختبار" })).status
    ).toBe(200);
    const work = await prisma.incomingWork.findMany({ where: { sourceId: p.id } });
    expect(work).toHaveLength(1);
    expect(work[0]).toMatchObject({ receivedById: pharmacy.userId, preparedById: pharmacy.userId, sentById: pharmacy.userId });
    expect((await list(pharmacy.token, "archive")).filter((x) => x.sourceId === p.id)).toHaveLength(1);
  });

  it("stamps the order's line once all its prescriptions got there", async () => {
    if (!pharmacy?.partnerId || !doctor || !patientId) return console.warn("SKIP: fixtures missing");
    const o = await makeOrder({ serviceType: "MEDICINE_DELIVERY", assignedLabId: null, assignedPharmacyId: pharmacy.partnerId });
    const [first, second] = [await makePrescription({ orderId: o.id }), await makePrescription({ orderId: o.id })];
    await elsewhere(pharmacy.token, "prescriptions", first.id, { status: "preparing" });
    expect(find(await list(pharmacy.token), o.id)).toMatchObject({ stage: "new", receivedAt: null });
    await elsewhere(pharmacy.token, "prescriptions", second.id, { status: "preparing" });
    const row = find(await list(pharmacy.token), o.id)!;
    expect(row.stage).toBe("received");
    expect(row.receivedAt).not.toBeNull();
    expect(await prisma.incomingWork.count({ where: { sourceId: { in: [first.id, second.id] } } })).toBe(0);
  });

  it("keeps one line when two staff press on two screens at once", async () => {
    if (!pharmacy?.partnerId || !doctor || !patientId) return console.warn("SKIP: fixtures missing");
    for (let i = 0; i < 5; i++) {
      const o = await makeOrder({ serviceType: "MEDICINE_DELIVERY", assignedLabId: null, assignedPharmacyId: pharmacy.partnerId });
      const p = await makePrescription({ orderId: o.id });
      const answers = await Promise.all([
        press(pharmacy.token, "order", o.id, { action: "receive" }),
        elsewhere(pharmacy.token, "prescriptions", p.id, { status: "preparing" }),
      ]);
      expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await prisma.incomingWork.count({ where: { sourceId: { in: [o.id, p.id] } } })).toBe(1);
    }
  });

  it("will not dispense an expired prescription", async () => {
    if (!pharmacy?.partnerId || !doctor || !patientId) return console.warn("SKIP: fixtures missing");
    const p = await makePrescription({ status: "ready", expiresAt: new Date(Date.now() - 86_400_000) });
    const res = await press(pharmacy.token, "prescription", p.id, { action: "send" });
    expect(res.status).toBe(422);
  });

  it("hands a rejected prescription back to the doctor and tells them why", async () => {
    if (!pharmacy?.partnerId || !doctor || !patientId) return console.warn("SKIP: fixtures missing");
    const p = await makePrescription();
    const res = await press(pharmacy.token, "prescription", p.id, {
      action: "reject",
      reason: "not_available",
    });
    expect(res.status).toBe(200);
    // Unrouted again — by answer #24 the patient may now pick a pharmacy.
    expect((await prisma.prescription.findUniqueOrThrow({ where: { id: p.id } })).pharmacyId).toBeNull();
    const notice = await prisma.notification.findFirst({
      where: { userId: doctor.userId, title: "رُفضت وصفة", createdAt: { gte: started } },
    });
    expect(notice?.body).toContain("غير متوفر");
  });

  it("is taken or refused, never both, when two staff press at once", async () => {
    if (!pharmacy?.partnerId || !doctor || !patientId) return console.warn("SKIP: fixtures missing");
    for (let i = 0; i < 4; i++) {
      const p = await makePrescription();
      const codes = await Promise.all([
        press(pharmacy.token, "prescription", p.id, { action: "receive" }),
        press(pharmacy.token, "prescription", p.id, { action: "reject", reason: "busy" }),
      ]);
      expect(codes.filter((r) => r.status === 200)).toHaveLength(1);
      const after = await prisma.prescription.findUniqueOrThrow({ where: { id: p.id } });
      expect(after.status === "preparing").toBe(after.pharmacyId !== null);
    }
  });

  it("a delivery opened for medicine already prepared does not come back as new", async () => {
    if (!pharmacy?.partnerId || !doctor || !patientId) return console.warn("SKIP: fixtures missing");
    const o = await makeOrder({ serviceType: "MEDICINE_DELIVERY", assignedLabId: null, assignedPharmacyId: pharmacy.partnerId, status: "NEW" });
    const p = await makePrescription({ status: "ready", orderId: o.id });
    const row = find(await list(pharmacy.token), o.id)!;
    expect([row.stage, row.next, row.canReject]).toEqual(["prepared", "send", false]);
    expect((await press(pharmacy.token, "order", o.id, { action: "reject", reason: "busy" })).status).toBe(409);
    expect((await press(pharmacy.token, "order", o.id, { action: "send", pharmacistName: "صيدلي الاختبار" })).status).toBe(200);
    expect((await prisma.prescription.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("delivered");
    const archived = (await list(pharmacy.token, "archive")).filter((r) => r.sourceId === o.id || r.sourceId === p.id);
    expect(archived).toHaveLength(1);
  });

  it("is not a lab's to see", async () => {
    if (!pharmacy?.partnerId || !lab || !doctor || !patientId) return console.warn("SKIP: fixtures missing");
    const p = await makePrescription();
    expect(find(await list(lab.token), p.id)).toBeUndefined();
  });
});

describe("a referral addressed to a lab", () => {
  /** A lab and a doctor in the same complex — the only pair a referral joins. */
  async function complexPair() {
    const labs = await prisma.partner.findMany({
      where: { type: "LAB", deletedAt: null, complexId: { not: null }, user: { isActive: true, deletedAt: null } },
      select: { id: true, complexId: true, userId: true },
    });
    for (const l of labs) {
      const from = await prisma.partner.findFirst({
        where: { complexId: l.complexId, type: "DOCTOR", deletedAt: null },
        select: { id: true },
      });
      if (from) return { lab: l, fromId: from.id, bearer: (await who({ id: l.userId }))! };
    }
    return null;
  }

  async function makeReferral(pair: NonNullable<Awaited<ReturnType<typeof complexPair>>>) {
    const r = await prisma.complexReferral.create({
      data: {
        complexId: pair.lab.complexId!,
        fromPartnerId: pair.fromId,
        toPartnerId: pair.lab.id,
        patientId: patientId!,
        patientName: "اختبار الوارد",
        patientPhone: "9647700000001",
        kind: "LAB",
        title: "CBC — اختبار",
      },
    });
    referralIds.push(r.id);
    return r;
  }

  it("needs a written result before «أرسلت», and a rejection is «مرفوضة», not «ملغاة»", async () => {
    if (!patientId) return console.warn("SKIP: no patient");
    const pair = await complexPair();
    if (!pair) return console.warn("SKIP: no lab shares a complex with a doctor");
    const token = pair.bearer.token;

    const r = await makeReferral(pair);
    expect(find(await list(token), r.id)!.stage).toBe("new");
    await press(token, "referral", r.id, { action: "receive" });
    expect((await prisma.complexReferral.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("received");
    await press(token, "referral", r.id, { action: "prepare" });
    expect((await prisma.complexReferral.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("in_progress");
    // A referral is only complete when it says what happened.
    expect((await press(token, "referral", r.id, { action: "send" })).status).toBe(422);
    await prisma.complexReferral.update({ where: { id: r.id }, data: { resultSummary: "Hb 13.5 — طبيعي" } });
    // #28 — a lab's referral is billed: «أرسلت» confirms the patient's cash.
    expect((await press(token, "referral", r.id, { action: "send" })).status).toBe(422);
    expect((await press(token, "referral", r.id, { action: "send", cashReceived: true })).status).toBe(200);
    expect((await prisma.complexReferral.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("completed");

    // Taken up on «الإحالات», the table still says when.
    const r3 = await makeReferral(pair);
    expect((await elsewhere(token, "referrals", r3.id, { status: "received" })).status).toBe(200);
    expect(find(await list(token), r3.id)!.receivedAt).not.toBeNull();

    const r2 = await makeReferral(pair);
    const res = await press(token, "referral", r2.id, { action: "reject", reason: "out_of_area" });
    expect(res.status).toBe(200);
    const after = await prisma.complexReferral.findUniqueOrThrow({
      where: { id: r2.id },
      include: { events: true },
    });
    expect(after.status).toBe("rejected");
    expect(after.events.some((e) => e.status === "rejected" && e.note?.includes("خارج المنطقة"))).toBe(true);

    // Listed once in the archive — through the rejection, with its reason —
    // not a second time through the referral's own «rejected» status.
    const archived = (await list(token, "archive")).filter((x) => x.sourceId === r2.id);
    expect(archived).toHaveLength(1);
    expect(archived[0].rejectReason).toContain("خارج المنطقة");
  });
});

describe("a lab's referral that lapsed or was called off", () => {
  async function lapsing(extra: Record<string, unknown>) {
    const l = await prisma.partner.findFirst({
      where: { type: "LAB", deletedAt: null, complexId: { not: null }, user: { isActive: true, deletedAt: null } },
      select: { id: true, complexId: true, userId: true },
    });
    const from = l && (await prisma.partner.findFirst({ where: { complexId: l.complexId, type: "DOCTOR", deletedAt: null } }));
    if (!l || !from || !patientId) return null;
    const r = await prisma.complexReferral.create({
      data: {
        complexId: l.complexId!,
        fromPartnerId: from.id,
        toPartnerId: l.id,
        patientId,
        patientName: "اختبار الوارد",
        patientPhone: "9647700000001",
        kind: "LAB",
        title: "CBC — اختبار",
        ...extra,
      },
    });
    referralIds.push(r.id);
    return { id: r.id, token: (await who({ id: l.userId }))!.token };
  }

  it("is not taken up past its expiry", async () => {
    const r = await lapsing({ expiresAt: new Date(Date.now() - 86_400_000) });
    if (!r) return console.warn("SKIP: no lab shares a complex with a doctor");
    expect((await press(r.token, "referral", r.id, { action: "receive" })).status).toBe(422);
    expect((await prisma.complexReferral.findUniqueOrThrow({ where: { id: r.id } })).orderId).toBeNull();
  });

  it("asks for no cash once its order is cancelled", async () => {
    const r = await lapsing({});
    if (!r) return console.warn("SKIP: no lab shares a complex with a doctor");
    await press(r.token, "referral", r.id, { action: "receive" });
    const { orderId } = await prisma.complexReferral.findUniqueOrThrow({ where: { id: r.id } });
    const told = await prisma.notification.count({ where: { userId: patientId!, createdAt: { gte: started }, body: { contains: "بإحالة من " } } });
    expect(told).toBeGreaterThan(0);
    await prisma.order.update({ where: { id: orderId! }, data: { status: "CANCELLED" } });
    const row = find(await list(r.token), r.id) as (Row & { cashDue?: boolean }) | undefined;
    expect([row?.amount, row?.cashDue]).toEqual([null, false]);
  });
});

describe("who may open the table", () => {
  it("refuses a doctor — it is a section's table", async () => {
    const d = await who({ role: "DOCTOR" });
    if (!d) return console.warn("SKIP: no DOCTOR");
    const { GET } = await import("@/app/api/incoming/route");
    const res = await GET(req("/api/incoming", d.token), {} as never);
    expect(res.status).toBe(403);
  });
});
