import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { assignProvider } from "@/server/services/order-dispatch";
import { lockWork } from "@/server/services/incoming-stamps";

/**
 * What a lab, a radiology centre and a pharmacy may still do with work that
 * another screen, a hold, a driver or a date has moved under them — through the
 * real handlers, on a patient and rows this file makes and removes.
 */

type Who = { userId: string; partnerId: string; token: string };
type Any = any;
const started = new Date();
const DAY = 86_400_000;
const later = () => new Date(Date.now() + 10 * DAY);
const past = () => new Date(Date.now() - DAY);

let lab: Who, centre: Who, pharmacy: Who, patient: Who, ops: Who;
let doctorId: string;
let complexId: string;
let fromPartnerId: string;
const referrals: string[] = [];

async function who(where: object): Promise<Who> {
  const u = await prisma.user.findFirstOrThrow({
    where: { deletedAt: null, isActive: true, ...where } as never,
    orderBy: { id: "asc" },
    select: { id: true, role: true, partner: { select: { id: true } } },
  });
  const partnerId = u.partner?.id ?? null;
  return { userId: u.id, partnerId: partnerId ?? "", token: await signAccessToken({ sub: u.id, role: u.role, partnerId, doctorProfileId: null }) };
}

const ROUTES = {
  "/api/incoming": () => import("@/app/api/incoming/route"),
  "/api/incoming/[source]/[id]": () => import("@/app/api/incoming/[source]/[id]/route"),
  "/api/lab-samples": () => import("@/app/api/lab-samples/route"),
  "/api/lab-samples/[id]": () => import("@/app/api/lab-samples/[id]/route"),
  "/api/radiology-requests": () => import("@/app/api/radiology-requests/route"),
  "/api/radiology-requests/[id]": () => import("@/app/api/radiology-requests/[id]/route"),
  "/api/v1/me/results": () => import("@/app/api/v1/me/results/route"),
} as const;

async function call(by: Who, method: string, route: keyof typeof ROUTES, params: Record<string, string> = {}, body?: unknown, query = "") {
  const mod = (await ROUTES[route]()) as Any;
  const url = Object.entries(params).reduce((u, [k, v]) => u.replace(`[${k}]`, v), route as string);
  const res: Response = await mod[method](
    new NextRequest(`http://localhost${url}${query}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${by.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve(params) }
  );
  const json = (await res.json()) as Any;
  return { status: res.status, data: json.data as Any, error: json.error as string | undefined };
}

const press = (by: Who, source: string, id: string, action: string, extra = {}) =>
  call(by, "POST", "/api/incoming/[source]/[id]", { source, id }, { action, ...extra });
const refuse = (by: Who, source: string, id: string) => press(by, source, id, "reject", { reason: "busy" });
const rowOf = async (by: Who, id: string, tab = "current") =>
  (await call(by, "GET", "/api/incoming", {}, undefined, `?tab=${tab}`)).data.find((r: Any) => r.sourceId === id);
const sample = (id: string, body: object) => call(lab, "PATCH", "/api/lab-samples/[id]", { id }, body);
const study = (id: string, body: object) => call(centre, "PATCH", "/api/radiology-requests/[id]", { id }, body);
const told = async () =>
  prisma.notification.findMany({ where: { userId: patient.userId }, orderBy: { createdAt: "asc" }, select: { title: true, body: true } });
const status = async (id: string) => (await prisma.prescription.findUniqueOrThrow({ where: { id } })).status;

const order = (serviceType: string, holder: object, extra: object = {}) =>
  prisma.order.create({
    data: {
      patientId: patient.userId,
      patientName: "اختبار الأقسام",
      patientPhone: "9647700000001",
      serviceType,
      status: "ASSIGNED",
      totalAmount: 10000,
      ...holder,
      ...extra,
    } as never,
  });
const paper = (kind: "PHARMACY" | "LAB" | "RADIOLOGY", extra: object = {}) =>
  prisma.prescription.create({
    data: {
      doctorId,
      patientId: patient.userId,
      kind,
      ...(kind === "PHARMACY" ? { pharmacyId: pharmacy.partnerId } : { recipientId: kind === "LAB" ? lab.partnerId : centre.partnerId }),
      medications: kind === "PHARMACY" ? [{ name: "باراسيتامول" }] : [],
      details: kind === "LAB" ? { tests: ["CBC", "Vitamin D"] } : {},
      routeVia: "DIRECT",
      expiresAt: later(),
      ...extra,
    } as never,
  });
const referral = async (toPartnerId: string, kind: "LAB" | "PHARMACY") => {
  const r = await prisma.complexReferral.create({
    data: {
      complexId,
      fromPartnerId,
      toPartnerId,
      patientId: patient.userId,
      patientName: "اختبار الأقسام",
      patientPhone: "9647700000001",
      kind,
      title: "اختبار الأقسام",
      expiresAt: later(),
    },
  });
  referrals.push(r.id);
  return r.id;
};
const register = (body: object) => call(lab, "POST", "/api/lab-samples", {}, { sampleType: "CBC", ...body });
/** All the way to «النتيجة جاهزة», then onward. */
async function finish(id: string, ...then: string[]) {
  for (const body of [{ status: "in_lab" }, { status: "testing" }, { status: "ready", results: { Hb: "13" } }, ...then.map((s) => ({ status: s }))]) {
    const r = await sample(id, body);
    expect(r.status, r.error).toBe(200);
  }
}

beforeAll(async () => {
  const u = await prisma.user.create({
    data: { phone: `9647${String(Date.now()).slice(-9)}`, name: "اختبار الأقسام", role: "PATIENT", isActive: true },
  });
  patient = await who({ id: u.id });
  const live = { is: { status: "ACTIVE" as const, deletedAt: null } };
  [lab, centre, pharmacy, ops] = [
    await who({ role: "LAB", partner: live }),
    await who({ role: "RADIOLOGY", partner: live }),
    await who({ role: "PHARMACY", partner: live }),
    await who({ role: "OPERATIONS" }),
  ];
  const d = await prisma.doctorProfile.findFirstOrThrow({
    where: { user: { isActive: true, deletedAt: null, partner: { is: { deletedAt: null } } } },
    orderBy: { id: "asc" },
    select: { id: true, user: { select: { partner: { select: { id: true } } } } },
  });
  doctorId = d.id;
  fromPartnerId = d.user.partner!.id;
  complexId = (await prisma.medicalComplex.findFirstOrThrow({ orderBy: { id: "asc" }, select: { id: true } })).id;
});

afterAll(async () => {
  const mine = { patientId: patient.userId };
  const orders = (await prisma.order.findMany({ where: mine, select: { id: true } })).map((o) => o.id);
  const papers = (await prisma.prescription.findMany({ where: mine, select: { id: true } })).map((p) => p.id);
  const on = { OR: [{ orderId: { in: orders } }, { prescriptionId: { in: papers } }] };
  await prisma.labSample.deleteMany({ where: on });
  await prisma.radiologyRequest.deleteMany({ where: on });
  await prisma.incomingWork.deleteMany({ where: { sourceId: { in: [...orders, ...papers, ...referrals] } } });
  await prisma.complexReferral.deleteMany({ where: { id: { in: referrals } } });
  await prisma.prescription.deleteMany({ where: mine });
  await prisma.orderTimeline.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.order.deleteMany({ where: { id: { in: orders } } });
  await prisma.notification.deleteMany({
    where: {
      createdAt: { gte: started },
      OR: [{ userId: patient.userId }, { type: { in: ["prescription_update", "referral_update", "result_ready"] } }],
    },
  });
  await prisma.user.delete({ where: { id: patient.userId } });
});

describe("registering a sample or a study takes the order up", () => {
  it("a lab cannot refuse, or take back «استلمت», once its sample is on it", async () => {
    const o = await order("LAB_TEST", { assignedLabId: lab.partnerId });
    expect((await register({ orderId: o.id })).status).toBe(201);
    const row = await rowOf(lab, o.id);
    expect([row.stage, row.next, row.canReject, row.undo.allowed]).toEqual(["received", "prepare", false, false]);
    expect(row.receivedAt).not.toBeNull();
    expect((await refuse(lab, "order", o.id)).status).toBe(409);
    expect((await press(lab, "order", o.id, "undo")).status).toBe(403);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).assignedLabId).toBe(lab.partnerId);
  });

  it("nor a centre whose study an employee registered", async () => {
    const o = await order("RADIOLOGY", { assignedRadiologyId: centre.partnerId });
    const r = await call(ops, "POST", "/api/radiology-requests", {}, { requestType: "صدر", orderId: o.id, centerId: centre.partnerId });
    expect(r.status, r.error).toBe(201);
    // The employee's help is not the centre's press: no time is claimed.
    expect(await rowOf(centre, o.id)).toMatchObject({ stage: "received", receivedAt: null, canReject: false });
    expect((await refuse(centre, "order", o.id)).status).toBe(409);
  });
});

describe("a request with two tests", () => {
  it("is ready, and sent, with the last sample — and so is its order", async () => {
    const p = await paper("LAB");
    const [a, b] = [(await register({ prescriptionId: p.id })).data.id, (await register({ prescriptionId: p.id })).data.id];
    const orderId = (await prisma.prescription.findUniqueOrThrow({ where: { id: p.id } })).orderId!;
    const steps = async () => (await prisma.orderTimeline.findMany({ where: { orderId, step: { gte: 9 } }, orderBy: { step: "asc" } })).map((t) => t.step);

    await finish(a, "sent_to_doctor", "sent_to_patient");
    expect(await status(p.id)).toBe("preparing");
    expect(await steps()).toEqual([]);
    expect((await rowOf(lab, p.id)).stage).toBe("received");

    await finish(b);
    expect(await status(p.id)).toBe("ready");
    expect(await steps()).toEqual([9]);
    await sample(b, { status: "sent_to_doctor" });
    expect(await status(p.id)).toBe("delivered");
    await sample(b, { status: "sent_to_patient" });
    expect((await steps()).length).toBe(2);
  });

  it("closes when two samples are sent in the same moment", async () => {
    const p = await paper("LAB");
    const ids = [(await register({ prescriptionId: p.id })).data.id, (await register({ prescriptionId: p.id })).data.id];
    for (const id of ids) await finish(id);
    await Promise.all(ids.map((id) => sample(id, { status: "sent_to_doctor" })));
    expect(await status(p.id)).toBe("delivered");
  });

  it("the same for two studies", async () => {
    const p = await paper("RADIOLOGY");
    const add = async () => (await call(centre, "POST", "/api/radiology-requests", {}, { requestType: "أشعة", prescriptionId: p.id })).data.id;
    const [a, b] = [await add(), await add()];
    const read = async (id: string) => {
      await study(id, { status: "imaged" });
      await study(id, { status: "report_ready", report: "سليم" });
      expect((await study(id, { status: "sent_to_doctor" })).status).toBe(200);
    };
    await read(a);
    expect(await status(p.id)).toBe("preparing");
    await read(b);
    expect(await status(p.id)).toBe("delivered");
  });
});

describe("«أرسلت» on a patient's own booking", () => {
  const upTo = async (by: Who, id: string) => {
    for (const action of ["receive", "prepare"]) expect((await press(by, "order", id, action)).status).toBe(200);
    return press(by, "order", id, "send");
  };

  it("waits for a sent result, from a lab and from a centre", async () => {
    for (const service of ["LAB_TEST", "HOME_LAB_TEST"]) {
      const o = await order(service, { assignedLabId: lab.partnerId });
      const r = await upTo(lab, o.id);
      expect([r.status, r.error]).toEqual([422, expect.stringContaining("العينات")]);
      await finish((await register({ orderId: o.id })).data.id, "sent_to_patient");
      expect((await press(lab, "order", o.id, "send")).status).toBe(200);
    }
    const o = await order("RADIOLOGY", { assignedRadiologyId: centre.partnerId });
    expect((await upTo(centre, o.id)).status).toBe(422);
  });

  it("does not ask a home blood draw for figures", async () => {
    const o = await order("HOME_BLOOD_DRAW", { assignedLabId: lab.partnerId });
    expect((await upTo(lab, o.id)).status).toBe(200);
  });
});

describe("work that meets the patient's cancel", () => {
  /** Someone holds the section's lock, cancels, and lets go: what waited must look again. */
  const cancelledMeanwhile = async (orderId: string, waiting: () => Promise<{ status: number }>) => {
    let late!: Promise<{ status: number }>;
    await prisma.$transaction(async (tx) => {
      await lockWork(tx, lab.partnerId, "order", orderId);
      late = waiting();
      await new Promise((r) => setTimeout(r, 400));
      await tx.order.update({ where: { id: orderId }, data: { status: "CANCELLED" } });
    });
    return (await late).status;
  };

  it("registers no sample and takes no press on an order cancelled in the same moment", async () => {
    const a = await order("LAB_TEST", { assignedLabId: lab.partnerId });
    expect(await cancelledMeanwhile(a.id, () => register({ orderId: a.id }))).toBe(422);
    expect(await prisma.labSample.count({ where: { orderId: a.id } })).toBe(0);
    const b = await order("LAB_TEST", { assignedLabId: lab.partnerId });
    expect(await cancelledMeanwhile(b.id, () => press(lab, "order", b.id, "receive"))).toBe(409);
    expect(await prisma.incomingWork.count({ where: { sourceId: b.id } })).toBe(0);
  });
});

describe("a request stored with somebody else's order", () => {
  it("is not joined to that person's sample", async () => {
    const other = await prisma.user.create({ data: { name: "مريض آخر", role: "PATIENT" } });
    try {
      const o = await order("LAB_TEST", { assignedLabId: lab.partnerId });
      const p = await paper("LAB", { orderId: o.id, patientId: other.id });
      const s = (await register({ orderId: o.id })).data.id;
      expect((await prisma.labSample.findUniqueOrThrow({ where: { id: s } })).prescriptionId).toBeNull();
      await prisma.prescription.delete({ where: { id: p.id } });
    } finally {
      await prisma.user.delete({ where: { id: other.id } });
    }
  });
});

describe("an order completed before the lab's part", () => {
  it("owes nothing for a home blood draw, and still owes the second of two samples", async () => {
    const draw = await order("HOME_BLOOD_DRAW", { assignedLabId: lab.partnerId }, { status: "COMPLETED" });
    expect(await rowOf(lab, draw.id, "archive")).toMatchObject({ resultMissing: false, note: null });
    const o = await order("LAB_TEST", { assignedLabId: lab.partnerId });
    const first = (await register({ orderId: o.id })).data.id;
    await register({ orderId: o.id });
    await finish(first, "sent_to_patient");
    await prisma.order.update({ where: { id: o.id }, data: { status: "COMPLETED" } });
    expect(await rowOf(lab, o.id, "archive")).toMatchObject({ resultMissing: true });
  });

  it("stays in the archive saying its result was not sent, until it is", async () => {
    const o = await order("LAB_TEST", { assignedLabId: lab.partnerId }, { status: "COMPLETED" });
    const row = await rowOf(lab, o.id, "archive");
    expect(row).toMatchObject({ resultMissing: true, sentAt: null, next: null });
    expect(row.note).toContain("العينات");
    await finish((await register({ orderId: o.id })).data.id, "sent_to_patient");
    expect(await rowOf(lab, o.id, "archive")).toMatchObject({ resultMissing: false, note: null });
  });
});

describe("an order the call centre holds", () => {
  it("moves on no screen; the figures and the report may still be written", async () => {
    const o = await order("LAB_TEST", { assignedLabId: lab.partnerId });
    const s = (await register({ orderId: o.id })).data.id;
    const r = await order("RADIOLOGY", { assignedRadiologyId: centre.partnerId });
    const x = (await call(centre, "POST", "/api/radiology-requests", {}, { requestType: "صدر", orderId: r.id })).data.id;
    await prisma.order.updateMany({ where: { id: { in: [o.id, r.id] } }, data: { status: "DELAYED" } });

    expect(await sample(s, { status: "in_lab" })).toMatchObject({ status: 409, error: expect.stringContaining("معلّق") });
    expect((await study(x, { status: "imaged" })).status).toBe(409);
    expect((await register({ orderId: o.id })).status).toBe(409);
    const saved = await sample(s, { results: { Hb: "12" } });
    expect(saved.status).toBe(200);
    expect(saved.data.next.blocked).toContain("معلّق");
    expect((await study(x, { report: "سليم" })).status).toBe(200);

    await prisma.order.update({ where: { id: o.id }, data: { status: "ASSIGNED" } });
    expect((await sample(s, { status: "in_lab" })).status).toBe(200);
  });
});

describe("the date of a scan", () => {
  it("reaches the patient when set and when changed, once each, until the scan is taken", async () => {
    const o = await order("RADIOLOGY", { assignedRadiologyId: centre.partnerId });
    const titles = async () => (await told()).filter((n) => n.title.includes("موعد فحصك")).map((n) => n.title);
    const mine = async () => (await call(patient, "GET", "/api/v1/me/results")).data.find((r: Any) => r.kind === "radiology" && r.id === id);
    const first = new Date(Date.now() + DAY).toISOString();
    const id = (
      await call(centre, "POST", "/api/radiology-requests", {}, { requestType: "رنين", orderId: o.id, appointmentDate: first })
    ).data.id;
    expect(await titles()).toEqual(["حُدّد موعد فحصك"]);
    expect((await mine()).appointmentDate).toBe(first);

    await study(id, { appointmentDate: first });
    expect(await titles()).toHaveLength(1);
    await study(id, { appointmentDate: new Date(Date.now() + 2 * DAY).toISOString() });
    expect(await titles()).toEqual(["حُدّد موعد فحصك", "تغيّر موعد فحصك"]);

    // Nobody is sent to a scan that was called off.
    await prisma.order.update({ where: { id: o.id }, data: { status: "CANCELLED" } });
    expect((await mine()).appointmentDate).toBeNull();
    await prisma.order.update({ where: { id: o.id }, data: { status: "ASSIGNED" } });

    await study(id, { status: "imaged" });
    expect((await mine()).appointmentDate).toBeNull();
  });
});

describe("a medicine the driver already handed over", () => {
  it("cannot be refused; the pharmacy only records who dispensed it, even late", async () => {
    const o = await order("MEDICINE_DELIVERY", { assignedPharmacyId: pharmacy.partnerId }, { status: "COMPLETED" });
    const p = await paper("PHARMACY", { orderId: o.id, expiresAt: past() });
    expect(await rowOf(pharmacy, p.id)).toMatchObject({ canReject: false, blocked: null, next: "receive", note: expect.stringContaining("سجّل الصرف") });
    expect((await refuse(pharmacy, "prescription", p.id)).status).toBe(409);
    const before = (await told()).length;
    await press(pharmacy, "prescription", p.id, "receive");
    await press(pharmacy, "prescription", p.id, "prepare");
    expect((await press(pharmacy, "prescription", p.id, "send", { pharmacistName: "صيدلي الاختبار" })).status).toBe(200);
    // They hold it: «وصفتك جاهزة» now would be wrong.
    expect((await told()).length).toBe(before);
  });

  it("is not confused with the finished visit it was written at", async () => {
    const visit = await order("IN_PERSON_CONSULT", {}, { status: "COMPLETED" });
    const p = await paper("PHARMACY", { orderId: visit.id });
    expect((await rowOf(pharmacy, p.id)).canReject).toBe(true);
    expect((await refuse(pharmacy, "prescription", p.id)).status).toBe(200);
  });
});

describe("a paper past its thirty days", () => {
  const expire = (id: string) => prisma.prescription.update({ where: { id }, data: { expiresAt: past() } });

  it("a pharmacy is told before it starts, and may refuse", async () => {
    const p = await paper("PHARMACY", { expiresAt: past() });
    expect(await rowOf(pharmacy, p.id)).toMatchObject({ next: null, blocked: "lapsed", canReject: true, note: "انتهت صلاحية الوصفة" });
    expect((await press(pharmacy, "prescription", p.id, "receive")).status).toBe(422);
    expect((await refuse(pharmacy, "prescription", p.id)).status).toBe(200);
  });

  it("a pharmacy may refuse one that ran out while it was being prepared, and the patient is told why", async () => {
    const p = await paper("PHARMACY");
    await press(pharmacy, "prescription", p.id, "receive");
    await press(pharmacy, "prescription", p.id, "prepare");
    expect((await refuse(pharmacy, "prescription", p.id)).status).toBe(409);
    await expire(p.id);
    expect((await press(pharmacy, "prescription", p.id, "send", { pharmacistName: "صيدلي الاختبار" })).status).toBe(422);
    expect(await rowOf(pharmacy, p.id)).toMatchObject({ stage: "prepared", canReject: true });
    expect((await refuse(pharmacy, "prescription", p.id)).status).toBe(200);
    expect(await prisma.prescription.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ pharmacyId: null, status: "new" });
    expect(await rowOf(pharmacy, p.id)).toBeUndefined();
    expect((await rowOf(pharmacy, p.id, "archive")).stage).toBe("rejected");
    expect((await told()).at(-1)).toMatchObject({ title: "اعتذرت الصيدلية عن وصفتك", body: expect.stringContaining("وصفة جديدة") });
  });

  it("the same inside its delivery order, which goes back to the call centre", async () => {
    const o = await order("MEDICINE_DELIVERY", { assignedPharmacyId: pharmacy.partnerId });
    const p = await paper("PHARMACY", { orderId: o.id, routeVia: "CALL_CENTRE", wantsDelivery: true });
    await press(pharmacy, "order", o.id, "receive");
    await expire(p.id);
    expect(await rowOf(pharmacy, o.id)).toMatchObject({ blocked: "lapsed", canReject: true, next: null });
    expect((await press(pharmacy, "order", o.id, "prepare")).status).toBe(422);
    expect((await refuse(pharmacy, "order", o.id)).status).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).assignedPharmacyId).toBeNull();
    expect(await prisma.prescription.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ pharmacyId: null, status: "new" });
    expect((await told()).at(-1)?.body).toContain("وصفة جديدة");
    // Nor does the dispatch board hand it to a second pharmacy, which could only refuse it too.
    const second = await prisma.partner.findFirstOrThrow({
      where: {
        type: "PHARMACY", status: "ACTIVE", deletedAt: null, id: { not: pharmacy.partnerId },
        serviceConfigs: { some: { serviceType: "MEDICINE_DELIVERY", status: { in: ["ACTIVE", "REACTIVATED"] } } },
      },
      orderBy: { id: "asc" },
    });
    await expect(
      assignProvider({ orderId: o.id, role: "PHARMACY", partnerId: second.id, actorId: ops.userId, confirmMismatch: true })
    ).rejects.toThrow("انتهت صلاحية الوصفة");
  });

  it("a lab that received its request in time finishes it from the incoming table", async () => {
    const p = await paper("LAB");
    const s = (await register({ prescriptionId: p.id })).data.id;
    await expire(p.id);
    await finish(s);
    expect((await rowOf(lab, p.id)).next).toBe("send");
    expect((await press(lab, "prescription", p.id, "send")).status).toBe(200);
    const late = await paper("LAB", { expiresAt: past() });
    expect((await press(lab, "prescription", late.id, "receive")).status).toBe(422);
  });

  it("a lab finishes a referral received in time; a pharmacy refuses it and its order is cancelled", async () => {
    const lapse = (id: string) => prisma.complexReferral.update({ where: { id }, data: { expiresAt: past() } });
    const toLab = await referral(lab.partnerId, "LAB");
    await press(lab, "referral", toLab, "receive");
    await lapse(toLab);
    expect(await rowOf(lab, toLab)).toMatchObject({ blocked: null, next: "prepare", canReject: false });
    expect((await press(lab, "referral", toLab, "prepare")).status).toBe(200);

    const toPharmacy = await referral(pharmacy.partnerId, "PHARMACY");
    await press(pharmacy, "referral", toPharmacy, "receive");
    const { orderId } = await prisma.complexReferral.findUniqueOrThrow({ where: { id: toPharmacy } });
    await lapse(toPharmacy);
    expect((await press(pharmacy, "referral", toPharmacy, "prepare")).status).toBe(422);
    expect((await refuse(pharmacy, "referral", toPharmacy)).status).toBe(200);
    expect((await prisma.complexReferral.findUniqueOrThrow({ where: { id: toPharmacy } })).status).toBe("rejected");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId! } })).status).toBe("CANCELLED");
    expect((await told()).at(-1)).toMatchObject({ title: "أُلغي طلبك", body: expect.stringContaining("إحالة جديدة") });
  });
});

describe("the time of each press, whichever line it was made on", () => {
  it("stays when the delivery is opened, and when it is cancelled", async () => {
    const p = await paper("PHARMACY", { routeVia: "CALL_CENTRE", wantsDelivery: true });
    await press(pharmacy, "prescription", p.id, "receive");
    const o = await order("MEDICINE_DELIVERY", { assignedPharmacyId: pharmacy.partnerId });
    await prisma.prescription.update({ where: { id: p.id }, data: { orderId: o.id } });

    const carried = await rowOf(pharmacy, o.id);
    expect(carried.stage).toBe("received");
    expect(carried.receivedAt).not.toBeNull();
    // Not a press this line holds, so not one it may take back.
    expect(carried.undo.allowed).toBe(false);

    expect((await press(pharmacy, "order", o.id, "prepare")).status).toBe(200);
    await prisma.order.update({ where: { id: o.id }, data: { status: "CANCELLED" } });
    const alone = await rowOf(pharmacy, p.id);
    expect([alone.stage, Boolean(alone.receivedAt), Boolean(alone.preparedAt)]).toEqual(["prepared", true, true]);
  });
});

describe("a referral a discount brought to nothing", () => {
  it("asks for no cash", async () => {
    const id = await referral(lab.partnerId, "LAB");
    await press(lab, "referral", id, "receive");
    const { orderId } = await prisma.complexReferral.findUniqueOrThrow({ where: { id } });
    await prisma.order.update({ where: { id: orderId! }, data: { totalAmount: 5000 } });
    expect((await rowOf(lab, id)).cashDue).toBe(true);
    await prisma.order.update({ where: { id: orderId! }, data: { totalAmount: 0 } });
    expect((await rowOf(lab, id)).cashDue).toBe(false);
  });
});
