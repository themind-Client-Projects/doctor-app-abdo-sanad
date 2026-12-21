import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * «وصفة جديدة» — one form, five documents (owner's answers #18, #20–#25),
 * through the real handlers on rows this file creates and removes.
 *
 * The pairing that matters is a doctor and a lab in the same complex: #23 sends
 * a lab request «إلى لوحة القسم المختار داخل المجمع», so that is the path a
 * real request takes.
 */

type Who = { userId: string; partnerId: string | null; doctorProfileId: string | null; token: string };

const started = new Date();
const docIds: string[] = [];
let appointmentId: string | null = null;
let joinedLabId: string | null = null;

let doctor: Who | null = null;
let lab: Who | null = null;
let pharmacy: Who | null = null;
let ops: Who | null = null;
let patient: Who | null = null;

async function who(where: object): Promise<Who | null> {
  const u = await prisma.user.findFirst({
    where: { deletedAt: null, isActive: true, ...where } as never,
    select: { id: true, role: true, partner: { select: { id: true } }, doctorProfile: { select: { id: true } } },
  });
  if (!u) return null;
  return {
    userId: u.id,
    partnerId: u.partner?.id ?? null,
    doctorProfileId: u.doctorProfile?.id ?? null,
    token: await signAccessToken({
      sub: u.id,
      role: u.role,
      partnerId: u.partner?.id ?? null,
      doctorProfileId: u.doctorProfile?.id ?? null,
    }),
  };
}

function req(url: string, bearer: string, method = "GET", body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;

async function create(body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/prescriptions/route");
  const res = await POST(req("/api/prescriptions", doctor!.token, "POST", { patientId: patient!.userId, ...body }), {} as never);
  const json = await res.json();
  if (json.data?.id) docIds.push(json.data.id);
  return { status: res.status, data: json.data, error: json.error };
}

async function incoming(token: string) {
  const { GET } = await import("@/app/api/incoming/route");
  const res = await GET(req("/api/incoming?tab=current", token), {} as never);
  return (await res.json()).data as { sourceId: string; title: string; stage: string }[];
}

async function mine() {
  const { GET } = await import("@/app/api/v1/me/prescriptions/route");
  const res = await GET(req("/api/v1/me/prescriptions", patient!.token), {} as never);
  return (await res.json()).data as { id: string; awaitingPharmacy: boolean; state: string; title: string }[];
}

async function press(token: string, id: string, action: string) {
  const { POST } = await import("@/app/api/incoming/[source]/[id]/route");
  return POST(req(`/api/incoming/prescription/${id}`, token, "POST", { action }), {
    params: Promise.resolve({ source: "prescription", id }),
  } as never);
}

beforeAll(async () => {
  // A doctor and an active lab in the same complex.
  const labs = await prisma.partner.findMany({
    where: { type: "LAB", complexId: { not: null }, deletedAt: null, status: "ACTIVE", user: { isActive: true } },
    select: { complexId: true, userId: true },
  });
  for (const l of labs) {
    const d = await prisma.partner.findFirst({
      where: { complexId: l.complexId, type: "DOCTOR", deletedAt: null, user: { isActive: true, doctorProfile: { isNot: null } } },
      select: { userId: true },
    });
    if (d) {
      doctor = await who({ id: d.userId });
      lab = await who({ id: l.userId });
      break;
    }
  }
  if (!lab) {
    // None in this database: an unattached lab joins a doctor's complex for the
    // run, or everything below would be skipped and pass for tested.
    const [d, l] = await Promise.all([
      prisma.partner.findFirst({
        where: { complexId: { not: null }, type: "DOCTOR", deletedAt: null, user: { isActive: true, doctorProfile: { isNot: null } } },
        select: { userId: true, complexId: true },
      }),
      prisma.partner.findFirst({
        where: { type: "LAB", complexId: null, deletedAt: null, status: "ACTIVE", user: { isActive: true } },
        select: { id: true, userId: true },
      }),
    ]);
    if (d && l) {
      await prisma.partner.update({ where: { id: l.id }, data: { complexId: d.complexId } });
      joinedLabId = l.id;
      doctor = await who({ id: d.userId });
      lab = await who({ id: l.userId });
    }
  }
  pharmacy = await who({ role: "PHARMACY", partner: { is: { status: "ACTIVE" } } });
  ops = await who({ role: "OPERATIONS" });
  patient = await who({ role: "PATIENT" });
  if (doctor?.doctorProfileId && patient) {
    // The doctor must be treating this patient, or the server refuses to let
    // them write for her — the fixture gives them an appointment together.
    const a = await prisma.appointment.create({
      data: { doctorId: doctor.doctorProfileId, patientId: patient.userId, date: new Date(), time: "10:00" },
    });
    appointmentId = a.id;
  }
});

afterAll(async () => {
  if (joinedLabId) await prisma.partner.update({ where: { id: joinedLabId }, data: { complexId: null } });
  await prisma.incomingWork.deleteMany({ where: { sourceId: { in: docIds } } });
  await prisma.labSample.deleteMany({ where: { prescriptionId: { in: docIds } } });
  // The orders «استلمت» opened.
  const opened = await prisma.prescription.findMany({ where: { id: { in: docIds }, orderId: { not: null } }, select: { orderId: true } });
  await prisma.prescription.updateMany({ where: { id: { in: docIds } }, data: { orderId: null } });
  await prisma.order.deleteMany({ where: { id: { in: opened.map((o) => o.orderId!) } } });
  await prisma.prescription.deleteMany({ where: { id: { in: docIds } } });
  if (appointmentId) await prisma.appointment.delete({ where: { id: appointmentId } });
  await prisma.notification.deleteMany({ where: { createdAt: { gte: started }, type: "prescription_update" } });
});

const ready = () => Boolean(doctor?.doctorProfileId && lab?.partnerId && patient);

describe("a draft is the doctor's alone (#18)", () => {
  it("saves incomplete, and refuses to send without one item (#22)", async () => {
    if (!ready()) return console.warn("SKIP: no doctor/lab complex pair");
    const draft = await create({ kind: "LAB", details: { tests: [] }, status: "draft" });
    expect(draft.status).toBe(201);
    expect(draft.data.status).toBe("draft");

    const sent = await create({ kind: "LAB", details: { tests: [] }, route: { via: "CALL_CENTRE" } });
    expect(sent.status).toBe(422);
  });

  it("is seen by no section and not by the patient, even with its recipient chosen", async () => {
    if (!ready()) return console.warn("SKIP: no doctor/lab complex pair");
    const d = await create({
      kind: "LAB",
      details: { tests: ["CBC"] },
      route: { via: "DIRECT", recipientId: lab!.partnerId },
      status: "draft",
    });
    expect(d.status).toBe(201);
    expect(d.data.recipientId).toBeNull();
    expect((await incoming(lab!.token)).some((r) => r.sourceId === d.data.id)).toBe(false);
    expect((await mine()).some((r) => r.id === d.data.id)).toBe(false);
  });
});

describe("a saved draft is finished and sent later (#18)", () => {
  it("sends what the form holds now, not what was first saved", async () => {
    if (!ready()) return console.warn("SKIP: no doctor/lab complex pair");
    const d = await create({ kind: "LAB", details: { tests: [] }, status: "draft" });
    const { POST: send } = await import("@/app/api/prescriptions/[id]/send/route");
    // Still no route: a lab request must be told where to go.
    const unrouted = await send(
      req(`/api/prescriptions/${d.data.id}/send`, doctor!.token, "POST", {
        patientId: patient!.userId,
        kind: "LAB",
        details: { tests: ["Lipid profile"] },
      }),
      ctx(d.data.id)
    );
    expect(unrouted.status).toBe(422);
    const res = await send(
      req(`/api/prescriptions/${d.data.id}/send`, doctor!.token, "POST", {
        patientId: patient!.userId,
        kind: "LAB",
        details: { tests: ["Lipid profile"] },
        route: { via: "DIRECT", recipientId: lab!.partnerId },
      }),
      ctx(d.data.id)
    );
    expect(res.status).toBe(200);
    const after = await prisma.prescription.findUniqueOrThrow({ where: { id: d.data.id } });
    expect(after.status).toBe("new");
    expect(after.recipientId).toBe(lab!.partnerId);
    expect(after.sentAt).not.toBeNull();
    expect((await incoming(lab!.token)).find((r) => r.sourceId === d.data.id)?.title).toContain("Lipid");
  });
});

describe("sending a lab request into the complex (#20, #21, #23)", () => {
  it("lands in the lab's incoming table, in the patient's app, and is readable by the lab", async () => {
    if (!ready()) return console.warn("SKIP: no doctor/lab complex pair");
    const d = await create({
      kind: "LAB",
      details: { tests: ["CBC", "HbA1c"], clinicalNotes: "متابعة سكري" },
      route: { via: "DIRECT", recipientId: lab!.partnerId },
    });
    expect(d.status).toBe(201);
    expect(d.data.status).toBe("new");
    expect(d.data.recipientId).toBe(lab!.partnerId);
    expect(d.data.expiresAt).not.toBeNull();

    const row = (await incoming(lab!.token)).find((r) => r.sourceId === d.data.id);
    expect(row?.title).toContain("CBC");
    expect((await mine()).find((r) => r.id === d.data.id)?.title).toBe("طلب تحاليل مختبرية");

    const { GET } = await import("@/app/api/prescriptions/[id]/route");
    expect((await GET(req(`/api/prescriptions/${d.data.id}`, lab!.token), ctx(d.data.id))).status).toBe(200);
    if (pharmacy) {
      expect((await GET(req(`/api/prescriptions/${d.data.id}`, pharmacy.token), ctx(d.data.id))).status).toBe(403);
    }
  });

  it("is kept in the doctor's patient file, not only the medicines (#23)", async () => {
    if (!ready()) return console.warn("SKIP: no doctor/lab complex pair");
    const d = await create({ kind: "LAB", details: { tests: ["TSH"] }, route: { via: "DIRECT", recipientId: lab!.partnerId } });
    const { GET } = await import("@/app/api/patients/[id]/file/route");
    const res = await GET(req(`/api/patients/${patient!.userId}/file`, doctor!.token), {
      params: Promise.resolve({ id: patient!.userId }),
    } as never);
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect((data.prescriptions as { id: string; kind: string }[]).find((p) => p.id === d.data.id)?.kind).toBe("LAB");
  });

  it("refuses a lab outside the doctor's complex", async () => {
    if (!ready()) return console.warn("SKIP: no doctor/lab complex pair");
    const outsider = await prisma.partner.findFirst({
      where: { type: "LAB", deletedAt: null, id: { not: lab!.partnerId! }, complexId: { not: (await prisma.partner.findUnique({ where: { id: lab!.partnerId! } }))!.complexId } },
      select: { id: true },
    });
    if (!outsider) return console.warn("SKIP: no lab outside the complex");
    const d = await create({ kind: "LAB", details: { tests: ["CBC"] }, route: { via: "DIRECT", recipientId: outsider.id } });
    expect(d.status).toBe(422);
  });
});

describe("after sending: no edits, cancel only before «استلمت» (#25)", () => {
  it("refuses the doctor's edit, then lets them cancel while still new", async () => {
    if (!ready()) return console.warn("SKIP: no doctor/lab complex pair");
    const d = await create({ kind: "LAB", details: { tests: ["CBC"] }, route: { via: "DIRECT", recipientId: lab!.partnerId } });

    const { PATCH, PUT } = await import("@/app/api/prescriptions/[id]/route");
    expect((await PATCH(req(`/api/prescriptions/${d.data.id}`, doctor!.token, "PATCH", { notes: "x" }), ctx(d.data.id))).status).toBe(409);
    const put = await PUT(
      req(`/api/prescriptions/${d.data.id}`, doctor!.token, "PUT", { patientId: patient!.userId, kind: "LAB", details: { tests: ["TSH"] } }),
      ctx(d.data.id)
    );
    expect(put.status).toBe(409);

    const { POST: cancel } = await import("@/app/api/prescriptions/[id]/cancel/route");
    expect((await cancel(req(`/api/prescriptions/${d.data.id}/cancel`, doctor!.token, "POST", {}), ctx(d.data.id))).status).toBe(200);
    expect((await incoming(lab!.token)).some((r) => r.sourceId === d.data.id)).toBe(false);
    expect((await mine()).find((r) => r.id === d.data.id)?.state).toBe("cancelled");
  });

  it("refuses to cancel once the lab pressed «استلمت»", async () => {
    if (!ready()) return console.warn("SKIP: no doctor/lab complex pair");
    const d = await create({ kind: "LAB", details: { tests: ["CBC"] }, route: { via: "DIRECT", recipientId: lab!.partnerId } });
    expect((await press(lab!.token, d.data.id, "receive")).status).toBe(200);

    const { POST: cancel } = await import("@/app/api/prescriptions/[id]/cancel/route");
    expect((await cancel(req(`/api/prescriptions/${d.data.id}/cancel`, doctor!.token, "POST", {}), ctx(d.data.id))).status).toBe(409);
    // And a lab's «أرسلت» is not a dispensing.
    await press(lab!.token, d.data.id, "prepare");
    // Nothing written, nothing sent.
    expect((await press(lab!.token, d.data.id, "send")).status).toBe(422);
    await prisma.labSample.create({
      data: { labId: lab!.partnerId!, sampleType: "CBC", status: "ready", results: { Hb: "13" }, prescriptionId: d.data.id },
    });
    expect((await press(lab!.token, d.data.id, "send")).status).toBe(200);
    const after = await prisma.prescription.findUniqueOrThrow({ where: { id: d.data.id } });
    expect(after.status).toBe("delivered");
    expect(after.dispensedAt).toBeNull();
  });
});

describe("a prescription with no pharmacy named goes to the patient (#24)", () => {
  it("needs a medicine's name and nothing else — the dose is optional (#22)", async () => {
    if (!ready()) return console.warn("SKIP: fixtures missing");
    const noName = await create({ kind: "PHARMACY", medications: [{ name: "", dose: "500mg" }] });
    expect(noName.status).toBe(400);
    const noDose = await create({ kind: "PHARMACY", medications: [{ name: "باراسيتامول" }], notes: "حبة عند الحاجة" });
    expect(noDose.status).toBe(201);
    expect(noDose.data.routeVia).toBe("PATIENT");
  });

  it("lets the patient pick a pharmacy, which then holds it", async () => {
    if (!ready() || !pharmacy?.partnerId) return console.warn("SKIP: fixtures missing");
    const d = await create({ kind: "PHARMACY", medications: [{ name: "أموكسيسيلين", dose: "500mg" }] });
    const listed = (await mine()).find((r) => r.id === d.data.id);
    expect(listed?.awaitingPharmacy).toBe(true);

    const { POST } = await import("@/app/api/v1/me/prescriptions/[id]/pharmacy/route");
    const res = await POST(
      req(`/api/v1/me/prescriptions/${d.data.id}/pharmacy`, patient!.token, "POST", { pharmacyId: pharmacy.partnerId }),
      ctx(d.data.id)
    );
    expect(res.status).toBe(200);
    expect((await incoming(pharmacy.token)).some((r) => r.sourceId === d.data.id)).toBe(true);
    // Chosen once — a second choice is refused.
    const again = await POST(
      req(`/api/v1/me/prescriptions/${d.data.id}/pharmacy`, patient!.token, "POST", { delivery: true }),
      ctx(d.data.id)
    );
    expect(again.status).toBe(409);
  });

  it("or hands it to the call centre to deliver, who routes it", async () => {
    if (!ready() || !pharmacy?.partnerId || !ops) return console.warn("SKIP: fixtures missing");
    const d = await create({ kind: "PHARMACY", medications: [{ name: "فيتامين د", dose: "50000" }] });
    const { POST } = await import("@/app/api/v1/me/prescriptions/[id]/pharmacy/route");
    await POST(req(`/api/v1/me/prescriptions/${d.data.id}/pharmacy`, patient!.token, "POST", { delivery: true }), ctx(d.data.id));
    expect((await prisma.prescription.findUniqueOrThrow({ where: { id: d.data.id } })).routeVia).toBe("CALL_CENTRE");

    const { POST: route } = await import("@/app/api/prescriptions/[id]/route-to/route");
    const res = await route(
      req(`/api/prescriptions/${d.data.id}/route-to`, ops.token, "POST", { recipientId: pharmacy.partnerId }),
      ctx(d.data.id)
    );
    expect(res.status).toBe(200);
    const after = await prisma.prescription.findUniqueOrThrow({ where: { id: d.data.id } });
    expect(after.pharmacyId).toBe(pharmacy.partnerId);
    expect(after.routedAt).not.toBeNull();
  });

  it("is not another patient's to route", async () => {
    if (!ready() || !pharmacy?.partnerId) return console.warn("SKIP: fixtures missing");
    const other = await who({ role: "PATIENT", id: { not: patient!.userId } });
    if (!other) return console.warn("SKIP: needs two patients");
    const d = await create({ kind: "PHARMACY", medications: [{ name: "أسبرين", dose: "81mg" }] });
    const { POST } = await import("@/app/api/v1/me/prescriptions/[id]/pharmacy/route");
    const res = await POST(
      req(`/api/v1/me/prescriptions/${d.data.id}/pharmacy`, other.token, "POST", { pharmacyId: pharmacy.partnerId }),
      ctx(d.data.id)
    );
    expect(res.status).toBe(404);
  });
});

describe("«أخرى» through the call centre (#21, #31)", () => {
  it("is marked handled, never assigned to a section", async () => {
    if (!ready() || !ops || !lab?.partnerId) return console.warn("SKIP: fixtures missing");
    const d = await create({ kind: "OTHER", details: { title: "سحب دم منزلي" }, route: { via: "CALL_CENTRE" } });
    expect(d.status).toBe(201);

    const { POST: route } = await import("@/app/api/prescriptions/[id]/route-to/route");
    const toLab = await route(
      req(`/api/prescriptions/${d.data.id}/route-to`, ops.token, "POST", { recipientId: lab.partnerId }),
      ctx(d.data.id)
    );
    expect(toLab.status).toBe(422);
    const handled = await route(
      req(`/api/prescriptions/${d.data.id}/route-to`, ops.token, "POST", { handled: true }),
      ctx(d.data.id)
    );
    expect(handled.status).toBe(200);
  });

  it("cannot be sent «directly» — there is no section for it", async () => {
    if (!ready()) return console.warn("SKIP: fixtures missing");
    const d = await create({ kind: "OTHER", details: { title: "تضميد" }, route: { via: "DIRECT", recipientId: lab!.partnerId } });
    expect(d.status).toBe(422);
  });
});
