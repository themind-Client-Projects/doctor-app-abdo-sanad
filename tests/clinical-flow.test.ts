import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * What an employee or a section records, and what the patient then reads —
 * through the real handlers, on an account and rows this file makes and removes.
 */

type Who = { userId: string; partnerId: string | null; token: string };
const stamp = Date.now();
const docs: string[] = [];
let ops: Who, patient: Who, other: Who, lab: Who, lab2: Who, centre: Who, pharmacy: Who, doctor: Who;
let doctorProfileId: string;
let governorateId: string;
let priceWas: boolean | null = null;

async function who(where: object): Promise<Who> {
  const u = await prisma.user.findFirstOrThrow({
    where: { deletedAt: null, isActive: true, ...where } as never,
    orderBy: { id: "asc" },
    select: { id: true, role: true, partner: { select: { id: true } }, doctorProfile: { select: { id: true } } },
  });
  const partnerId = u.partner?.id ?? null;
  return {
    userId: u.id,
    partnerId,
    token: await signAccessToken({ sub: u.id, role: u.role, partnerId, doctorProfileId: u.doctorProfile?.id ?? null }),
  };
}

const ROUTES = {
  "/api/prescriptions": () => import("@/app/api/prescriptions/route"),
  "/api/prescriptions/[id]": () => import("@/app/api/prescriptions/[id]/route"),
  "/api/prescriptions/[id]/route-to": () => import("@/app/api/prescriptions/[id]/route-to/route"),
  "/api/prescriptions/[id]/cancel": () => import("@/app/api/prescriptions/[id]/cancel/route"),
  "/api/prescriptions/[id]/delivery-order": () => import("@/app/api/prescriptions/[id]/delivery-order/route"),
  "/api/v1/me/prescriptions/[id]/pharmacy": () => import("@/app/api/v1/me/prescriptions/[id]/pharmacy/route"),
  "/api/incoming": () => import("@/app/api/incoming/route"),
  "/api/lab-samples": () => import("@/app/api/lab-samples/route"),
  "/api/lab-samples/[id]": () => import("@/app/api/lab-samples/[id]/route"),
  "/api/radiology-requests": () => import("@/app/api/radiology-requests/route"),
  "/api/radiology-requests/[id]": () => import("@/app/api/radiology-requests/[id]/route"),
  "/api/sanad-sessions": () => import("@/app/api/sanad-sessions/route"),
  "/api/sanad-sessions/[id]": () => import("@/app/api/sanad-sessions/[id]/route"),
  "/api/blood-bank": () => import("@/app/api/blood-bank/route"),
  "/api/blood-bank/[id]": () => import("@/app/api/blood-bank/[id]/route"),
  "/api/v1/me/results": () => import("@/app/api/v1/me/results/route"),
  "/api/v1/me/prescriptions": () => import("@/app/api/v1/me/prescriptions/route"),
  "/api/v1/me/blood-bank": () => import("@/app/api/v1/me/blood-bank/route"),
  "/api/medical-records/[patientId]": () => import("@/app/api/medical-records/[patientId]/route"),
  "/api/patients": () => import("@/app/api/patients/route"),
} as const;

async function call(by: Who, method: string, route: keyof typeof ROUTES, id?: string | null, body?: unknown, query = "") {
  const mod = (await ROUTES[route]()) as unknown as Record<string, (r: NextRequest, c: unknown) => Promise<Response>>;
  const res = await mod[method](
    new NextRequest(`http://localhost${route.replace(/\[\w+\]/, id ?? "")}${query}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${by.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ id, patientId: id }) }
  );
  const json = (await res.json()) as any;
  return { status: res.status, data: json.data, error: json.error as string | undefined, meta: json.meta };
}

async function press(by: Who, id: string, action: string, source = "prescription", extra = {}) {
  const { POST } = await import("@/app/api/incoming/[source]/[id]/route");
  const res = await POST(
    new NextRequest(`http://localhost/api/incoming/${source}/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${by.token}` },
      body: JSON.stringify({ action, ...extra }),
    }),
    { params: Promise.resolve({ source, id }) } as never
  );
  return { status: res.status, ...((await res.json()) as { error?: string }) };
}

async function send(kind: string, extra: Record<string, unknown>) {
  const r = await call(ops, "POST", "/api/prescriptions", null, {
    patientId: patient.userId,
    doctorId: doctorProfileId,
    kind,
    status: "new",
    ...extra,
  });
  expect(r.status, r.error).toBe(201);
  docs.push(r.data.id);
  return r.data.id as string;
}
const labRequest = () => send("LAB", { details: { tests: ["CBC"] }, route: { via: "DIRECT", recipientId: lab.partnerId } });
const ordersOf = (docId: string) => prisma.order.findMany({ where: { intake: { path: ["fromPrescriptionId"], equals: docId } } });
const linked = async (docId: string) => (await prisma.prescription.findUniqueOrThrow({ where: { id: docId } })).orderId;
const titles = async (userId = patient.userId) =>
  (await prisma.notification.findMany({ where: { userId, createdAt: { gte: new Date(stamp) } }, orderBy: { createdAt: "asc" } })).map((n) => n.title);
const paper = async (id: string) => (await call(patient, "GET", "/api/v1/me/prescriptions")).data.find((p: any) => p.id === id);
const results = async () => (await call(patient, "GET", "/api/v1/me/results")).data as any[];

beforeAll(async () => {
  governorateId = (await prisma.governorate.findFirstOrThrow({ select: { id: true } })).id;
  const account = (n: number) =>
    prisma.user.create({
      data: { phone: `9647${String(stamp + n).slice(-9)}`, name: `أحمد اختبار السريري ${stamp + n}`, role: "PATIENT", isActive: true, governorateId, area: "الكرادة" },
    });
  patient = await who({ id: (await account(0)).id });
  other = await who({ id: (await account(1)).id });
  ops = await who({ role: "OPERATIONS" });
  const live = { is: { status: "ACTIVE" as const, deletedAt: null } };
  lab = await who({ role: "LAB", partner: live });
  lab2 = await who({ role: "LAB", partner: { is: { ...live.is, id: { not: lab.partnerId! } } } });
  centre = await who({ role: "RADIOLOGY", partner: live });
  pharmacy = await who({ role: "PHARMACY", partner: live });
  const d = await prisma.doctorProfile.findFirstOrThrow({
    where: { user: { role: "DOCTOR", isActive: true, deletedAt: null, partner: { is: { deletedAt: null } } } },
    select: { id: true, userId: true },
  });
  doctorProfileId = d.id;
  doctor = await who({ id: d.userId });
});

afterAll(async () => {
  if (priceWas !== null) await prisma.priceConfig.update({ where: { serviceType: "LAB_TEST" }, data: { isActive: priceWas } });
  const people = [patient.userId, other.userId];
  const orders = (await prisma.order.findMany({ where: { patientId: { in: people } }, select: { id: true } })).map((o) => o.id);
  await prisma.labSample.deleteMany({ where: { OR: [{ prescriptionId: { in: docs } }, { orderId: { in: orders } }] } });
  await prisma.radiologyRequest.deleteMany({ where: { OR: [{ prescriptionId: { in: docs } }, { orderId: { in: orders } }] } });
  await prisma.incomingWork.deleteMany({ where: { sourceId: { in: [...docs, ...orders] } } });
  await prisma.prescription.deleteMany({ where: { patientId: { in: people } } });
  await prisma.appointment.deleteMany({ where: { patientId: { in: people } } });
  await prisma.order.deleteMany({ where: { id: { in: orders } } });
  await prisma.bloodBankRequest.deleteMany({ where: { OR: [{ userId: { in: people } }, { fullName: { contains: String(stamp) } }] } });
  await prisma.notification.deleteMany({ where: { createdAt: { gte: new Date(stamp) }, body: { contains: "اختبار السريري" } } });
  await prisma.notification.deleteMany({ where: { createdAt: { gte: new Date(stamp) }, type: "prescription_update", userId: { in: [lab, pharmacy, centre, doctor].map((w) => w.userId) } } });
  await prisma.notification.deleteMany({ where: { userId: { in: people } } });
  await prisma.user.deleteMany({ where: { id: { in: people } } });
});

describe("a doctor's lab request opens one order on «استلمت»", () => {
  it("one order for a double press, priced, told to the patient with its amount", async () => {
    const id = await labRequest();
    const twice = await Promise.all([press(lab, id, "receive"), press(lab, id, "receive")]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    const made = await ordersOf(id);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ status: "ASSIGNED", serviceType: "LAB_TEST", assignedLabId: lab.partnerId, referringPartnerId: null, paymentStatus: "PENDING" });
    expect(await linked(id)).toBe(made[0].id);
    expect(Number(made[0].totalAmount)).toBeGreaterThan(0);
    const told = await prisma.notification.findMany({ where: { userId: patient.userId, title: "تم تسجيل طلبك" } });
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain("المبلغ");
    // The section sees one row for it, with the amount to collect.
    const rows = (await call(lab, "GET", "/api/incoming", null, undefined, "?tab=current")).data.filter((r: any) => [id, made[0].id].includes(r.sourceId));
    expect(rows.map((r: any) => [r.sourceType, r.amount])).toEqual([["prescription", Number(made[0].totalAmount)]]);
  });

  it("opens none when the patient already booked that request at the same lab", async () => {
    const id = await labRequest();
    const booked = await prisma.order.create({
      data: { patientId: patient.userId, patientName: "اختبار", patientPhone: "9647", serviceType: "LAB_TEST", status: "NEW", assignedLabId: lab.partnerId },
    });
    expect((await press(lab, id, "receive")).status).toBe(200);
    expect(await ordersOf(id)).toHaveLength(0);
    expect(await linked(id)).toBe(booked.id);
    // Undoing the receipt leaves the patient's own booking alone.
    expect((await press(lab, id, "undo")).status).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: booked.id } })).status).toBe("NEW");
    await prisma.prescription.update({ where: { id }, data: { orderId: null } });
    await prisma.order.update({ where: { id: booked.id }, data: { status: "CANCELLED" } });
  });

  it("with no configured price it stays unpriced and the result still goes out", async () => {
    const price = await prisma.priceConfig.findUniqueOrThrow({ where: { serviceType: "LAB_TEST" }, select: { isActive: true } });
    priceWas = price.isActive;
    await prisma.priceConfig.update({ where: { serviceType: "LAB_TEST" }, data: { isActive: false } });
    const id = await labRequest();
    // Registering the sample takes the request up, as «استلمت» does.
    const s = await call(lab, "POST", "/api/lab-samples", null, { sampleType: "CBC", prescriptionId: id });
    expect(s.status, s.error).toBe(201);
    const [order] = await ordersOf(id);
    expect(order.totalAmount).toBeNull();
    expect(s.data).toMatchObject({ orderId: order.id, prescriptionId: id, status: "received" });
    expect((await prisma.notification.findFirst({ where: { userId: patient.userId, body: { contains: order.orderNumber.slice(-8) } } }))?.body).toContain("لم يُحدَّد السعر بعد");
    for (const body of [{ status: "in_lab" }, { status: "testing" }, { status: "ready", results: { Hb: { value: "13.4" } } }, { status: "sent_to_doctor" }, { status: "sent_to_patient" }]) {
      const r = await call(lab, "PATCH", "/api/lab-samples/[id]", s.data.id, body);
      expect(r.status, r.error).toBe(200);
    }
    // Reached through the order AND the request, and listed once.
    expect((await results()).filter((r) => r.id === s.data.id)).toMatchObject([{ results: { Hb: { value: "13.4" } } }]);
    await prisma.priceConfig.update({ where: { serviceType: "LAB_TEST" }, data: { isActive: price.isActive } });
    priceWas = null;
  });

  it("undoing «استلمت» cancels its order, and is refused once a sample is on it", async () => {
    const id = await labRequest();
    await press(lab, id, "receive");
    expect((await press(lab, id, "undo")).status).toBe(200);
    expect((await ordersOf(id))[0].status).toBe("CANCELLED");
    expect(await linked(id)).toBeNull();
    // Pressed again it opens a live one.
    await press(lab, id, "receive");
    const open = (await ordersOf(id)).filter((o) => o.status !== "CANCELLED");
    expect(open).toHaveLength(1);
    await call(lab, "POST", "/api/lab-samples", null, { sampleType: "CBC", prescriptionId: id });
    expect((await press(lab, id, "undo")).status).toBe(409);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: open[0].id } })).status).toBe("ASSIGNED");
  });

  it("a pharmacy's prescription opens none", async () => {
    const id = await send("PHARMACY", { medications: [{ name: "دواء" }], route: { via: "DIRECT", recipientId: pharmacy.partnerId } });
    expect((await press(pharmacy, id, "receive")).status).toBe(200);
    expect(await linked(id)).toBeNull();
  });
});

describe("the time of each step is kept whichever screen took it (#10)", () => {
  const work = (id: string) => prisma.incomingWork.findMany({ where: { sourceId: id } });

  it("a lab working from «العينات»", async () => {
    const id = await labRequest();
    const s = (await call(lab, "POST", "/api/lab-samples", null, { sampleType: "دم", prescriptionId: id })).data.id;
    const row = (await call(lab, "GET", "/api/incoming", null, undefined, "?tab=current")).data.find((r: any) => r.sourceId === id);
    expect([row.stage, Boolean(row.receivedAt)]).toEqual(["received", true]);
    for (const body of [{ status: "in_lab" }, { status: "testing" }, { status: "ready", results: { Hb: "13.5" } }, { status: "sent_to_doctor" }]) {
      const r = await call(lab, "PATCH", "/api/lab-samples/[id]", s, body);
      expect(r.status, r.error).toBe(200);
    }
    const rows = await work(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ partnerId: lab.partnerId, receivedById: lab.userId, preparedById: lab.userId, sentById: lab.userId });
  });

  it("a radiology centre working from «طلبات الأشعة»; an employee's help is not its press", async () => {
    const request = () => send("RADIOLOGY", { details: { exams: [{ exam: "CT:chest" }] }, route: { via: "DIRECT", recipientId: centre.partnerId } });
    const id = await request();
    expect((await call(centre, "POST", "/api/radiology-requests", null, { requestType: "أشعة", prescriptionId: id })).status).toBe(201);
    expect(await work(id)).toMatchObject([{ partnerId: centre.partnerId, receivedById: centre.userId, preparedAt: null }]);
    const helped = await request();
    await call(ops, "POST", "/api/radiology-requests", null, { requestType: "أشعة", prescriptionId: helped, centerId: centre.partnerId });
    expect(await work(helped)).toHaveLength(0);
  });
});

describe("who may register and write a result", () => {
  let sampleId: string;
  it("only the lab holding the request, at the first rung, empty", async () => {
    const id = await labRequest();
    expect((await call(lab2, "POST", "/api/lab-samples", null, { sampleType: "x", prescriptionId: id })).status).toBe(422);
    for (const w of [pharmacy, doctor, centre]) {
      expect((await call(w, "POST", "/api/lab-samples", null, { sampleType: "x", prescriptionId: id })).status).toBe(403);
    }
    expect((await call(lab, "POST", "/api/lab-samples", null, { sampleType: "x", prescriptionId: id, status: "sent_to_patient", results: { a: "b" } })).status).toBe(400);
    expect((await call(ops, "POST", "/api/lab-samples", null, { sampleType: "x", labId: "nope", prescriptionId: id })).status).toBe(422);
    const s = await call(lab, "POST", "/api/lab-samples", null, { sampleType: "Glucose", prescriptionId: id });
    expect(s.status, s.error).toBe(201);
    sampleId = s.data.id;
  });

  it("refuses a jump, an empty «جاهزة», an employee's figures and any step back", async () => {
    const patch = (by: Who, body: object) => call(by, "PATCH", "/api/lab-samples/[id]", sampleId, body);
    expect((await patch(ops, { status: "ready" })).status).toBe(409);
    expect((await patch(ops, { status: "in_lab" })).status).toBe(200);
    expect((await patch(lab, { status: "testing" })).status).toBe(200);
    expect((await patch(lab, { status: "ready" })).status).toBe(422);
    expect((await patch(ops, { results: { G: "90" } })).status).toBe(403);
    expect((await patch(lab2, { results: { G: "90" } })).status).toBe(403);
    expect((await patch(lab, { status: "ready", results: { G: "90" } })).status).toBe(200);

    // Ready at the lab: neither «نتائجي» nor the medical file opens it.
    expect((await results()).find((r) => r.id === sampleId).results).toBeNull();
    const own = await call(patient, "GET", "/api/medical-records/[patientId]", patient.userId);
    expect(own.data.latestLabResults.some((r: any) => r.id === sampleId)).toBe(false);

    expect((await patch(ops, { status: "sent_to_doctor" })).status).toBe(200);
    expect(await titles(doctor.userId)).toContain("وصلت نتيجة تحليل");
    expect((await patch(ops, { status: "sent_to_patient" })).status).toBe(200);
    expect((await patch(ops, { status: "received" })).status).toBe(409);
    expect(await titles()).toContain("وصلتك نتيجة تحليلك");
  });

  it("a change after sending is the lab's correction: logged, and the patient told", async () => {
    expect((await call(ops, "PATCH", "/api/lab-samples/[id]", sampleId, { results: { G: "1" } })).status).toBe(403);
    expect((await call(lab, "PATCH", "/api/lab-samples/[id]", sampleId, { results: { G: "95" } })).status).toBe(200);
    expect(await titles()).toContain("صُحّحت نتيجة تحليلك");
    const line = await prisma.activityLog.findFirst({ where: { entityId: sampleId, action: { contains: "تصحيح" } } });
    expect(JSON.stringify(line?.details)).toContain("90");
  });

  it("a lab, a pharmacy and a centre do not open the whole medical file", async () => {
    for (const w of [lab, pharmacy, centre]) {
      expect((await call(w, "GET", "/api/medical-records/[patientId]", patient.userId)).status).toBe(403);
    }
    expect((await call(other, "GET", "/api/medical-records/[patientId]", patient.userId)).status).toBe(403);
  });
});

describe("a radiology report reaches the patient at the last stage only", () => {
  it("hidden through every endpoint until then", async () => {
    const id = await send("RADIOLOGY", { details: { exams: [{ exam: "CT:chest" }] }, route: { via: "DIRECT", recipientId: centre.partnerId } });
    const s = await call(centre, "POST", "/api/radiology-requests", null, { requestType: "مفراس", prescriptionId: id });
    expect(s.status, s.error).toBe(201);
    const sid = s.data.id;
    const seen = async () => {
      const mine = (await results()).find((r) => r.id === sid);
      const file = (await call(patient, "GET", "/api/medical-records/[patientId]", patient.userId)).data.latestRadiology.find((r: any) => r.id === sid);
      return [mine.report, mine.images, file.report, file.images];
    };
    const secret = ["لا كسور", ["https://pacs.example/a"]];
    const steps = [{ status: "imaged" }, { status: "report_ready", report: secret[0], images: secret[1] }, { status: "images_attached" }];
    for (const body of steps) {
      const r = await call(centre, "PATCH", "/api/radiology-requests/[id]", sid, body);
      expect(r.status, r.error).toBe(200);
      expect(await seen()).toEqual([null, [], null, null]);
    }
    expect(await titles()).not.toContain("وصلك تقرير الأشعة");
    expect((await call(ops, "PATCH", "/api/radiology-requests/[id]", sid, { status: "sent_to_doctor" })).status).toBe(200);
    expect(await seen()).toEqual([...secret, ...secret]);
    expect(await titles()).toContain("وصلك تقرير الأشعة");
    expect(await titles(doctor.userId)).toContain("وصل تقرير أشعة");
  });
});

describe("the call centre places a request", () => {
  it("can correct a wrong pharmacy, and gets a refused one back", async () => {
    const id = await send("PHARMACY", { medications: [{ name: "دواء" }], route: { via: "CALL_CENTRE" } });
    const to = (body: object) => call(ops, "POST", "/api/prescriptions/[id]/route-to", id, body);
    expect((await to({ recipientId: lab.partnerId })).status).toBe(422);
    expect((await call(ops, "PATCH", "/api/prescriptions/[id]", id, { status: "preparing" })).status).toBe(422);
    expect((await to({ recipientId: pharmacy.partnerId })).status).toBe(200);
    expect(await titles()).toContain(`وُجّه إلى ${(await prisma.partner.findUniqueOrThrow({ where: { id: pharmacy.partnerId! } })).name}`);
    expect((await press(pharmacy, id, "reject", "prescription", { reason: "busy" })).status).toBe(200);
    const row = await prisma.prescription.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ pharmacyId: null, routedAt: null, routeVia: "CALL_CENTRE", status: "new" });
    expect((await paper(id)).state).toBe("awaiting");
    // Received, it is the pharmacy's.
    await to({ recipientId: pharmacy.partnerId });
    await press(pharmacy, id, "receive");
    expect((await to({ reopen: true })).status).toBe(409);
    // #25 — nobody rewrites what the doctor signed; and no rung is skipped.
    expect((await call(ops, "PATCH", "/api/prescriptions/[id]", id, { medications: [{ name: "Warfarin" }] })).status).toBe(400);
    expect((await call(ops, "PATCH", "/api/prescriptions/[id]", id, { status: "delivered" })).status).toBe(409);
    expect((await call(ops, "PATCH", "/api/prescriptions/[id]", id, { status: "ready" })).status).toBe(200);
    expect((await call(ops, "PATCH", "/api/prescriptions/[id]", id, { status: "delivered" })).status).toBe(422);
    expect((await call(ops, "PATCH", "/api/prescriptions/[id]", id, { status: "delivered", pharmacistName: "زينب" })).status).toBe(200);
    expect(await titles()).toEqual(expect.arrayContaining(["وصفتك جاهزة", "سُلّمت وصفتك"]));
    expect((await call(ops, "PATCH", "/api/prescriptions/[id]", id, { status: "returned" })).status).toBe(200);
    expect((await paper(id)).state).toBe("returned");
  });

  it("«تمت المعالجة» closes the paper, and can be taken back", async () => {
    const id = await send("OTHER", { details: { title: "تنظيم موعد" }, route: { via: "CALL_CENTRE" } });
    expect((await call(ops, "POST", "/api/prescriptions/[id]/route-to", id, { handled: true })).status).toBe(200);
    expect((await paper(id)).state).toBe("handled");
    expect((await call(doctor, "POST", "/api/prescriptions/[id]/cancel", id, {})).status).toBe(409);
    expect((await call(ops, "POST", "/api/prescriptions/[id]/route-to", id, { reopen: true })).status).toBe(200);
    expect((await paper(id)).state).toBe("awaiting");
  });

  it("cancelling the document cancels the order it became — unless paid or started", async () => {
    const make = async () => {
      const id = await send("OTHER", { details: { title: "تضميد", service: "NURSING" }, route: { via: "CALL_CENTRE" } });
      expect((await call(ops, "POST", "/api/prescriptions/[id]/route-to", id, { createOrder: true })).status).toBe(200);
      return { id, order: (await ordersOf(id))[0] };
    };
    const free = await make();
    expect((await paper(free.id)).state).toBe("ordered");
    expect((await call(doctor, "POST", "/api/prescriptions/[id]/cancel", free.id, {})).status).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: free.order.id } })).status).toBe("CANCELLED");
    for (const data of [{ paymentStatus: "PAID" as const }, { status: "IN_TRANSIT" as const }]) {
      const held = await make();
      await prisma.order.update({ where: { id: held.order.id }, data });
      expect((await call(doctor, "POST", "/api/prescriptions/[id]/cancel", held.id, {})).status).toBe(409);
      expect((await prisma.prescription.findUniqueOrThrow({ where: { id: held.id } })).status).toBe("new");
      expect((await prisma.order.findUniqueOrThrow({ where: { id: held.order.id } })).status).not.toBe("CANCELLED");
    }
  });
});

describe("a patient's delivery request becomes one order on the employee's press", () => {
  it("once, with the address required, following the pharmacy", async () => {
    const id = await send("PHARMACY", { medications: [{ name: "دواء" }] });
    const to = { patientPhone: "07701234567", governorateId, address: "شارع 14" };
    const deliver = (body: object = to) => call(ops, "POST", "/api/prescriptions/[id]/delivery-order", id, body);
    expect((await deliver()).status).toBe(409); // nobody asked yet
    expect((await call(patient, "POST", "/api/v1/me/prescriptions/[id]/pharmacy", id, { delivery: true })).status).toBe(200);
    expect(await ordersOf(id)).toHaveLength(0); // never by itself
    expect((await deliver({ ...to, address: "" })).status).toBe(400);
    expect((await deliver({ ...to, patientPhone: "123456789" })).status).toBe(422);
    expect((await call(pharmacy, "POST", "/api/prescriptions/[id]/delivery-order", id, to)).status).toBe(403);
    expect((await Promise.all([deliver(), deliver()])).map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await deliver()).status).toBe(409);
    const [order, ...rest] = await ordersOf(id);
    expect(rest).toHaveLength(0);
    // No pharmacy yet: no price is made up, and no driver chosen.
    expect(order).toMatchObject({ serviceType: "MEDICINE_DELIVERY", status: "NEW", address: "شارع 14", patientPhone: "9647701234567", assignedPharmacyId: null, assignedDriverId: null, totalAmount: null });
    await call(ops, "POST", "/api/prescriptions/[id]/route-to", id, { recipientId: pharmacy.partnerId });
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.assignedPharmacyId).toBe(pharmacy.partnerId);
    expect(after.totalAmount).not.toBeNull();
    // One row for the pharmacy; refusing it hands the prescription back too.
    expect((await press(pharmacy, order.id, "reject", "order", { reason: "busy" })).status).toBe(200);
    expect(await prisma.prescription.findUniqueOrThrow({ where: { id } })).toMatchObject({ pharmacyId: null, routedAt: null, orderId: order.id });
  });
});

describe("إدارة سند", () => {
  it("shows the calls patients booked, and moves them forward to an ended visit", async () => {
    const visit = await prisma.appointment.create({
      data: { doctorId: doctorProfileId, patientId: patient.userId, type: "ONLINE", date: new Date(), time: "10:00" },
    });
    const list = (await call(ops, "GET", "/api/sanad-sessions", null, undefined, "?day=today&limit=100")).data;
    expect(list.find((r: any) => r.id === visit.id)).toMatchObject({ stage: "waiting", doctorState: expect.any(String) });
    const to = (status: string) => call(ops, "PATCH", "/api/sanad-sessions/[id]", visit.id, { status });
    expect((await to("ended")).status).toBe(409);
    for (const s of ["calling", "in_session"]) expect((await to(s)).status).toBe(200);
    expect((await to("calling")).status).toBe(409);
    expect((await Promise.all([to("ended"), to("ended")])).map((r) => r.status).sort()).toEqual([200, 409]);
    const row = await prisma.appointment.findUniqueOrThrow({ where: { id: visit.id } });
    expect(row).toMatchObject({ status: "completed", callStage: "ended", callStartedAt: expect.any(Date), callEndedAt: expect.any(Date) });
    expect((await titles()).filter((t) => t === "اكتملت زيارتك")).toHaveLength(1);
    expect((await call(lab, "GET", "/api/sanad-sessions")).status).toBe(403);
  });
});

describe("بنك الدم", () => {
  it("matches a real, available donor of the same group, and tells both sides without naming either", async () => {
    const make = async (w: Who, body: object) =>
      (await call(w, "POST", "/api/v1/me/blood-bank", null, { fullName: `اسم كامل سري ${stamp}`, phone: "07712345678", governorateId, bloodType: "AB_NEG", ...body })).data.id as string;
    const donor = await make(other, { requestType: "DONOR" });
    const need = await make(patient, { requestType: "REQUESTER", operationType: "ولادة", bagsNeeded: 2, operationPlace: "مستشفى اليرموك" });
    const patch = (id: string, body: object) => call(ops, "PATCH", "/api/blood-bank/[id]", id, body);

    expect((await patch(need, { status: "matched" })).status).toBe(422);
    expect((await patch(need, { status: "matched", donorId: donor })).status).toBe(422); // not approved
    expect((await patch(donor, { status: "fulfilled" })).status).toBe(422);
    expect((await patch(donor, { approved: true })).status).toBe(200);
    expect(await titles(other.userId)).toContain("اعتُمدت استمارة التبرع");

    const offered = async (group: string) =>
      (await call(ops, "GET", "/api/blood-bank", null, undefined, `?approved=yes&available=yes&bloodType=${group}&limit=100`)).data.map((d: any) => d.id);
    expect(await offered("AB_NEG")).toContain(donor);
    expect(await offered("O_NEG")).not.toContain(donor);
    await prisma.bloodBankRequest.update({ where: { id: donor }, data: { available: false } });
    expect(await offered("AB_NEG")).not.toContain(donor);
    expect((await patch(need, { status: "matched", donorId: donor })).status).toBe(422);
    await prisma.bloodBankRequest.update({ where: { id: donor }, data: { available: true, bloodType: "O_NEG" } });
    expect((await patch(need, { status: "matched", donorId: donor })).status).toBe(422);
    await prisma.bloodBankRequest.update({ where: { id: donor }, data: { bloodType: "AB_NEG" } });

    // Starting the calls tells the patient, and no donor.
    const before = (await titles(other.userId)).length;
    expect((await patch(need, { status: "broadcast" })).status).toBe(200);
    const at = (await prisma.bloodBankRequest.findUniqueOrThrow({ where: { id: need } })).broadcastAt;
    expect(await titles()).toContain("يجري التواصل مع المتبرعين لطلب الدم");
    expect(await titles(other.userId)).toHaveLength(before);
    await patch(need, { notes: "x" });
    expect((await prisma.bloodBankRequest.findUniqueOrThrow({ where: { id: need } })).broadcastAt).toEqual(at);

    const draw = new Date(Date.now() + 86_400_000).toISOString();
    expect((await patch(need, { status: "matched", donorId: donor, donorName: `اسم كامل سري ${stamp}`, drawAppointment: draw })).status).toBe(200);
    expect(await titles()).toContain("وُجد متبرع لطلب الدم");
    expect(await titles(other.userId)).toContain("اختير تبرعك لطلب دم");
    const mine = await call(patient, "GET", "/api/v1/me/blood-bank");
    expect(mine.data.requests[0]).toMatchObject({ status: "matched", drawAppointment: draw });
    expect((await call(other, "GET", "/api/v1/me/blood-bank")).data.donor.nextDraw).toBe(draw);
    const notices = await prisma.notification.findMany({ where: { userId: { in: [patient.userId, other.userId] }, type: "blood_bank" } });
    for (const text of [JSON.stringify(mine.data), JSON.stringify(notices)]) {
      expect(text).not.toContain("اسم كامل سري");
      expect(text).not.toContain("7712345678");
    }
  });
});

describe("the employee finds a patient as the caller says it", () => {
  it("by «احمد» for «أحمد», and by 07… for a number stored 964…", async () => {
    const phone = (await prisma.user.findUniqueOrThrow({ where: { id: patient.userId } })).phone!;
    for (const q of [`احمد اختبار السريري ${stamp}`, `0${phone.slice(3)}`]) {
      const r = await call(ops, "GET", "/api/patients", null, undefined, `?q=${encodeURIComponent(q)}`);
      expect(r.data.map((p: any) => p.id), q).toContain(patient.userId);
    }
  });
});
