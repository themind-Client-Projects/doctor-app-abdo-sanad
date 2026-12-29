import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { canAccessPatientRecord } from "@/server/services/patient-access";
import { changedFields, rebaseDraft } from "@/components/features/clinical/record-draft";
import { GET as readRecord, PUT as writeRecord } from "@/app/api/medical-records/[patientId]/route";
import { GET as myPatients } from "@/app/api/dashboard/patients/route";
import { GET as listReferrals, POST as sendReferral } from "@/app/api/referrals/route";
import { GET as getReferral, PATCH as moveReferral } from "@/app/api/referrals/[id]/route";
import { GET as recipients } from "@/app/api/referrals/recipients/route";
import { GET as myPartner } from "@/app/api/partners/me/route";
import { GET as listPrescriptions, POST as writePrescription } from "@/app/api/prescriptions/route";
import { PATCH as movePrescription, PUT as saveDraft } from "@/app/api/prescriptions/[id]/route";
import { POST as routeTo } from "@/app/api/prescriptions/[id]/route-to/route";
import { GET as myPapers } from "@/app/api/v1/me/prescriptions/route";
import { POST as choosePharmacy } from "@/app/api/v1/me/prescriptions/[id]/pharmacy/route";
import { PATCH as moveAppointment } from "@/app/api/appointments/[id]/route";

/**
 * The doctor's papers — file, prescription, referral, appointment — through the
 * real routes. Each block is a defect the December audit confirmed. Every
 * person, complex and paper here is made by this file and removed by it.
 */

const RUN = randomUUID().slice(0, 8);
const DAY = 86_400_000;
const past = () => new Date(Date.now() - DAY);
const future = () => new Date(Date.now() + 20 * DAY);

type Role = "DOCTOR" | "LAB" | "PHARMACY" | "PATIENT" | "OPERATIONS";
type Who = { userId: string; partnerId: string; doctorProfileId: string | null; token: string; role: Role };

let doctor: Who, colleague: Who, lab: Who, pharmacy: Who, otherPharmacy: Who, patient: Who, stranger: Who, ops: Who;
let complexId = "";
const userIds: string[] = [];
const orderIds: string[] = [];

async function person(role: Role, name: string): Promise<Who> {
  const partnered = role === "DOCTOR" || role === "LAB" || role === "PHARMACY";
  const u = await prisma.user.create({
    data: {
      name,
      role,
      email: `papers-${RUN}-${userIds.length}@test.invalid`,
      ...(partnered ? { partner: { create: { type: role, name, phone: "07700000000", status: "ACTIVE" } } } : {}),
      ...(role === "DOCTOR" ? { doctorProfile: { create: {} } } : {}),
    },
    select: { id: true, partner: { select: { id: true } }, doctorProfile: { select: { id: true } } },
  });
  userIds.push(u.id);
  const ids = { partnerId: u.partner?.id ?? null, doctorProfileId: u.doctorProfile?.id ?? null };
  return {
    userId: u.id,
    role,
    partnerId: ids.partnerId ?? "",
    doctorProfileId: ids.doctorProfileId,
    token: await signAccessToken({ sub: u.id, role, ...ids }),
  };
}

const identity = (w: Who) =>
  ({ userId: w.userId, role: w.role, partnerId: w.partnerId || null, doctorProfileId: w.doctorProfileId }) as never;

const req = (path: string, by: Who, method = "GET", body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${by.token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const at = (params: Record<string, string>) => ({ params: Promise.resolve(params) }) as never;
const none = undefined as never;
const read = async (res: Response) => ({ status: res.status, ...(await res.json()) });

const referral = (extra: Record<string, unknown> = {}) =>
  prisma.complexReferral.create({
    data: {
      complexId,
      fromPartnerId: doctor.partnerId,
      toPartnerId: lab.partnerId,
      patientId: patient.userId,
      patientName: "مريض الأوراق",
      patientPhone: "07700000001",
      kind: "LAB",
      title: "تحليل CBC",
      clinical: { tests: ["CBC"] },
      expiresAt: future(),
      ...extra,
    } as never,
  });
const patchReferral = async (by: Who, id: string, body: unknown) =>
  read(await moveReferral(req(`/api/referrals/${id}`, by, "PATCH", body), at({ id })));

const prescription = (extra: Record<string, unknown> = {}) =>
  prisma.prescription.create({
    data: {
      doctorId: doctor.doctorProfileId!,
      patientId: patient.userId,
      medications: [{ name: "باراسيتامول" }],
      routeVia: "PATIENT",
      sentAt: new Date(),
      expiresAt: future(),
      ...extra,
    } as never,
  });

async function order(extra: Record<string, unknown> = {}) {
  const o = await prisma.order.create({
    data: {
      orderNumber: `TEST-PP-${RUN}-${orderIds.length}`,
      patientId: patient.userId,
      patientName: "مريض الأوراق",
      patientPhone: "07700000001",
      serviceType: "MEDICINE_DELIVERY",
      status: "COMPLETED",
      source: "DIRECT",
      area: "المنصور",
      address: "زقاق 3",
      ...extra,
    } as never,
  });
  orderIds.push(o.id);
  return o;
}

const member = (w: Who, inside: boolean) =>
  prisma.partner.update({ where: { id: w.partnerId }, data: { complexId: inside ? complexId : null } });

beforeAll(async () => {
  doctor = await person("DOCTOR", "طبيب الأوراق");
  colleague = await person("DOCTOR", "طبيب زميل");
  lab = await person("LAB", "مختبر الأوراق");
  pharmacy = await person("PHARMACY", "صيدلية الأوراق");
  otherPharmacy = await person("PHARMACY", "صيدلية أخرى");
  patient = await person("PATIENT", "مريض الأوراق");
  stranger = await person("PATIENT", "مريض غريب");
  ops = await person("OPERATIONS", "موظف الأوراق");
  const complex = await prisma.medicalComplex.create({ data: { partnerId: doctor.partnerId, name: `مجمع ${RUN}` } });
  complexId = complex.id;
  for (const w of [colleague, lab, pharmacy]) await member(w, true);
  // The doctor treats this patient.
  await prisma.appointment.create({
    data: { doctorId: doctor.doctorProfileId!, patientId: patient.userId, date: new Date(Date.now() + 3 * DAY), time: "10:00" },
  });
});

afterAll(async () => {
  const partners = await prisma.partner.findMany({ where: { userId: { in: userIds } }, select: { id: true } });
  const partnerIds = partners.map((p) => p.id);
  const doctors = [doctor, colleague].flatMap((d) => d?.doctorProfileId ?? []);
  await prisma.incomingWork.deleteMany({ where: { partnerId: { in: partnerIds } } });
  await prisma.complexReferral.deleteMany({ where: { fromPartnerId: { in: partnerIds } } });
  await prisma.prescription.deleteMany({ where: { doctorId: { in: doctors } } });
  await prisma.appointment.deleteMany({ where: { doctorId: { in: doctors } } });
  await prisma.orderTimeline.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.partner.updateMany({ where: { id: { in: partnerIds } }, data: { complexId: null } });
  await prisma.medicalComplex.deleteMany({ where: { id: complexId } });
  await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.activityLog.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe("two people on one medical file (doctor-1)", () => {
  const put = async (body: unknown, by = doctor) =>
    read(await writeRecord(req(`/api/medical-records/${patient.userId}`, by, "PUT", body), at({ patientId: patient.userId })));
  const file = () => prisma.patientMedicalRecord.findUnique({ where: { patientId: patient.userId } });

  it("refuses a save made on an older copy, and keeps what the other wrote", async () => {
    const opened = await read(
      await readRecord(req(`/api/medical-records/${patient.userId}`, doctor), at({ patientId: patient.userId }))
    );
    expect(opened.data.updatedAt).toBeNull();
    expect((await put({ allergies: ["بنسلين"], expectedUpdatedAt: null })).status).toBe(200);

    // A second form, opened when there was no file yet.
    const late = await put({ allergies: [], expectedUpdatedAt: null });
    expect(late.status).toBe(409);
    expect(late.error.message ?? late.error).toContain("عُدّل الملف للتو");
    expect((await file())?.allergies).toEqual(["بنسلين"]);

    const first = (await file())!.updatedAt.toISOString();
    expect((await put({ chronicDiseases: ["السكري"], expectedUpdatedAt: first })).status).toBe(200);
    expect((await put({ allergies: [], expectedUpdatedAt: first })).status).toBe(409);
    expect(await file()).toMatchObject({ allergies: ["بنسلين"], chronicDiseases: ["السكري"] });
  });

  it("lets only one of two saves made at the same moment through", async () => {
    const expectedUpdatedAt = (await file())!.updatedAt.toISOString();
    const both = await Promise.all([
      put({ medicalHistory: "أ", expectedUpdatedAt }),
      put({ medicalHistory: "ب", expectedUpdatedAt }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("still takes the older app's save, which does not say what it read", async () => {
    expect((await put({ medicalHistory: "ربو" })).status).toBe(200);
  });

  it("sends only what was changed, and puts it back on a newer copy", () => {
    const was = { medicalHistory: "", chronicDiseases: ["ربو"], allergies: [], currentMedications: ["أ", "ب"], treatingDoctorId: "" };
    const mine = { ...was, chronicDiseases: ["ربو", "السكري"], currentMedications: ["ب"] };
    expect(changedFields(mine, was)).toEqual({ chronicDiseases: ["ربو", "السكري"], currentMedications: ["ب"] });
    const now = { ...was, allergies: ["بنسلين"], chronicDiseases: ["ربو", "الضغط"], medicalHistory: "عملية" };
    expect(rebaseDraft(mine, was, now)).toEqual({
      medicalHistory: "عملية",
      chronicDiseases: ["ربو", "الضغط", "السكري"],
      allergies: ["بنسلين"],
      currentMedications: ["ب"],
      treatingDoctorId: "",
    });
  });
});

describe("a paper taken back takes the patient's file with it (doctor-2)", () => {
  const holds = async (w: Who) => {
    const listed = await read(await myPatients(req("/api/dashboard/patients", w), none));
    const inList = (listed.data as { id: string }[]).some((p) => p.id === stranger.userId);
    expect(await canAccessPatientRecord(identity(w), stranger.userId)).toBe(inList);
    return inList;
  };

  it("on a referral withdrawn or refused before it was received", async () => {
    const r = await referral({ patientId: stranger.userId });
    expect(await holds(lab)).toBe(true);
    for (const status of ["cancelled", "rejected"]) {
      await prisma.complexReferral.update({ where: { id: r.id }, data: { status } });
      expect(await holds(lab), status).toBe(false);
      expect(await holds(doctor), "the sender held them already").toBe(true);
    }
    // Received first: they did treat them.
    await prisma.referralEvent.create({ data: { referralId: r.id, status: "received" } });
    expect(await holds(lab)).toBe(true);
    await prisma.complexReferral.delete({ where: { id: r.id } });
  });

  it("on a request sent to the wrong section and cancelled", async () => {
    const p = await prescription({ patientId: stranger.userId, kind: "LAB", recipientId: lab.partnerId, routeVia: "DIRECT" });
    expect(await holds(lab)).toBe(true);
    await prisma.prescription.update({ where: { id: p.id }, data: { status: "cancelled" } });
    expect(await holds(lab)).toBe(false);
    await prisma.prescription.delete({ where: { id: p.id } });
  });
});

describe("a doctor cannot name somebody else's order (doctor-3, security-5)", () => {
  const body = { kind: "PHARMACY", medications: [{ name: "أ" }] };

  it("is refused in the body, and no name leaks from it", async () => {
    const o = await order({ patientId: stranger.userId, patientName: "اسم الغريب" });
    const res = await read(
      await writePrescription(req("/api/prescriptions", doctor, "POST", { ...body, patientId: patient.userId, orderId: o.id }), none)
    );
    expect(res.status).toBe(400);
    expect(await prisma.prescription.count({ where: { orderId: o.id } })).toBe(0);
  });

  it("drops an old draft's order when its patient changes, and keeps it otherwise", async () => {
    await prisma.appointment.create({
      data: { doctorId: doctor.doctorProfileId!, patientId: stranger.userId, date: new Date(), time: "11:00" },
    });
    const o = await order();
    const d = await prescription({ status: "draft", orderId: o.id, sentAt: null });
    const save = (patientId: string) =>
      saveDraft(req(`/api/prescriptions/${d.id}`, doctor, "PUT", { ...body, patientId, status: "draft" }), at({ id: d.id }));
    expect((await save(patient.userId)).status).toBe(200);
    expect((await prisma.prescription.findUniqueOrThrow({ where: { id: d.id } })).orderId).toBe(o.id);
    expect((await save(stranger.userId)).status).toBe(200);
    expect((await prisma.prescription.findUniqueOrThrow({ where: { id: d.id } })).orderId).toBeNull();
  });
});

describe("thirty days: who may still finish (doctor-4, doctor-5)", () => {
  it("lets the lab finish what it received in time, and nobody start late", async () => {
    const started = await referral({ status: "in_progress", expiresAt: past() });
    const seen = await read(await getReferral(req(`/api/referrals/${started.id}`, lab), at({ id: started.id })));
    expect(seen.data.isExpired).toBe(false);
    expect((await patchReferral(lab, started.id, { resultSummary: "سليم" })).status).toBe(200);

    const late = await referral({ expiresAt: past() });
    expect((await patchReferral(lab, late.id, { status: "received" })).status).toBe(422);
    expect((await patchReferral(doctor, late.id, { status: "cancelled" })).status).toBe(200);

    const medicine = await referral({ status: "received", expiresAt: past(), kind: "PHARMACY", toPartnerId: pharmacy.partnerId, clinical: {} });
    expect((await patchReferral(pharmacy, medicine.id, { status: "in_progress" })).status).toBe(422);
  });

  it("stops an expired prescription at every stage, and says so before the press", async () => {
    for (const [status, next] of [["new", "preparing"], ["preparing", "ready"], ["ready", "delivered"]]) {
      const p = await prescription({ status, pharmacyId: pharmacy.partnerId, expiresAt: past() });
      const listed = await read(await listPrescriptions(req("/api/prescriptions?limit=100", pharmacy), none));
      const row = (listed.data as { id: string; next: { blocked: string | null } }[]).find((r) => r.id === p.id);
      expect(row?.next.blocked, status).toContain("انتهت صلاحية الوصفة");
      const moved = await movePrescription(
        req(`/api/prescriptions/${p.id}`, pharmacy, "PATCH", { status: next, pharmacistName: "صيدلي" }),
        at({ id: p.id })
      );
      expect(moved.status, status).toBeGreaterThanOrEqual(400);
      expect((await prisma.prescription.findUniqueOrThrow({ where: { id: p.id } })).status).toBe(status);
    }
  });

  it("is not placed at a section that could only refuse it", async () => {
    const p = await prescription({ routeVia: "CALL_CENTRE", expiresAt: past() });
    const res = await routeTo(req(`/api/prescriptions/${p.id}/route-to`, ops, "POST", { recipientId: pharmacy.partnerId }), at({ id: p.id }));
    expect(res.status).toBe(422);
  });
});

describe("the call centre's hold reaches the referrals screen (sections-6)", () => {
  it("stops every step of the section, and still keeps what it found", async () => {
    const held = await order({ serviceType: "LAB_TEST", status: "DELAYED", assignedLabId: lab.partnerId });
    const r = await referral({ status: "received", orderId: held.id });
    expect((await patchReferral(lab, r.id, { status: "in_progress" })).status).toBe(409);
    const fresh = await referral({ status: "sent", orderId: held.id });
    expect((await patchReferral(lab, fresh.id, { status: "received" })).status).toBe(409);
    expect((await patchReferral(lab, r.id, { resultSummary: "قراءة أولى" })).status).toBe(200);
    await prisma.order.update({ where: { id: held.id }, data: { status: "ASSIGNED" } });
    expect((await patchReferral(lab, r.id, { status: "in_progress" })).status).toBe(200);
  });
});

describe("leaving the complex keeps the papers already written (owner-3)", () => {
  it("lets the lab finish and both read, and refuses a new one", async () => {
    const r = await referral({ status: "received" });
    await member(lab, false);
    try {
      const listed = await read(await listReferrals(req("/api/referrals", lab), none));
      expect((listed.data as { id: string }[]).some((x) => x.id === r.id)).toBe(true);
      const mine = await read(await recipients(req("/api/referrals/recipients", lab), none));
      expect(mine.data).toMatchObject({ complex: null, recipients: [], hasReferrals: true });
      // What the menu reads to keep «الإحالات» in sight.
      expect((await read(await myPartner(req("/api/partners/me", lab), none))).data).toMatchObject({ complex: null, hasReferrals: true });
      expect((await patchReferral(lab, r.id, { status: "in_progress" })).status).toBe(200);
      const back = await read(await getReferral(req(`/api/referrals/${r.id}`, doctor), at({ id: r.id })));
      expect(back.data.direction).toBe("outgoing");

      const fresh = await sendReferral(
        req("/api/referrals", lab, "POST", {
          toPartnerId: doctor.partnerId,
          patientId: patient.userId,
          kind: "DOCTOR",
          title: "مراجعة",
          clinical: { reason: "مراجعة" },
        }),
        none
      );
      expect(fresh.status).toBeGreaterThanOrEqual(400);
    } finally {
      await member(lab, true);
    }
  });

  it("shows nothing to a partner who is party to none", async () => {
    const mine = await read(await recipients(req("/api/referrals/recipients", otherPharmacy), none));
    expect(mine.data).toMatchObject({ complex: null, hasReferrals: false });
  });
});

describe("where the patient went next stays between those two (doctor-9)", () => {
  it("hides the onward note from the first sender, and shows it to who sent it on", async () => {
    const parent = await referral({ status: "re_referred" });
    await prisma.referralEvent.create({ data: { referralId: parent.id, status: "re_referred", note: "أُعيدت إلى طبيب زميل" } });
    await referral({ parentId: parent.id, fromPartnerId: lab.partnerId, toPartnerId: colleague.partnerId, kind: "DOCTOR", clinical: {} });
    const seenBy = async (w: Who) => {
      const res = await read(await getReferral(req(`/api/referrals/${parent.id}`, w), at({ id: parent.id })));
      return (res.data.events as { status: string; note: string | null }[]).find((e) => e.status === "re_referred")?.note;
    };
    expect(await seenBy(doctor)).toBeNull();
    expect(await seenBy(lab)).toBe("أُعيدت إلى طبيب زميل");
  });
});

describe("a referral whose order comes to nothing asks for no cash", () => {
  it("answers cashDue by the amount", async () => {
    const o = await order({ serviceType: "LAB_TEST", status: "ASSIGNED", assignedLabId: lab.partnerId, totalAmount: 0 });
    const r = await referral({ status: "received", orderId: o.id });
    const due = async () => (await read(await getReferral(req(`/api/referrals/${r.id}`, lab), at({ id: r.id })))).data.cashDue;
    expect(await due()).toBe(false);
    await prisma.order.update({ where: { id: o.id }, data: { totalAmount: 7000 } });
    expect(await due()).toBe(true);
  });
});

describe("a pharmacy chosen, refused, delivered (patient-10, patient-11, sections-3)", () => {
  const choose = async (id: string, body: unknown = { pharmacyId: otherPharmacy.partnerId }) =>
    read(await choosePharmacy(req(`/api/v1/me/prescriptions/${id}/pharmacy`, patient, "POST", body), at({ id })));
  const paper = async (id: string) => {
    const res = await read(await myPapers(req("/api/v1/me/prescriptions", patient), none));
    return (res.data as { id: string; state: string; awaitingPharmacy: boolean }[]).find((p) => p.id === id)!;
  };

  it("does not tell the patient of a «new prescription» they chose a pharmacy for", async () => {
    const p = await prescription();
    expect((await choose(p.id)).status).toBe(200);
    const told = await prisma.notification.findMany({ where: { userId: patient.userId }, select: { title: true } });
    expect(told.map((n) => n.title)).toContain("وُجّه إلى صيدلية أخرى");
    expect(told.map((n) => n.title)).not.toContain("وصفة طبية جديدة");
    expect(await prisma.notification.count({ where: { userId: otherPharmacy.userId } })).toBeGreaterThan(0);
  });

  it("asks for another pharmacy after a refusal, not for another doctor's visit", async () => {
    const p = await prescription();
    expect(await paper(p.id)).toMatchObject({ awaitingPharmacy: true });
    expect((await paper(p.id)).state).not.toBe("choose_again");
    await prisma.incomingWork.create({
      data: { partnerId: pharmacy.partnerId, sourceType: "prescription", sourceId: p.id, rejectedAt: new Date(), rejectReason: "غير متوفر" },
    });
    expect(await paper(p.id)).toMatchObject({ awaitingPharmacy: true, state: "choose_again" });
  });

  it("sends delivered medicine to no second pharmacy", async () => {
    const o = await order();
    const p = await prescription({ orderId: o.id });
    expect((await paper(p.id)).awaitingPharmacy).toBe(false);
    expect((await choose(p.id)).status).toBe(409);
    expect((await choose(p.id, { delivery: true })).status).toBe(409);

    const central = await prescription({ orderId: o.id, routeVia: "CALL_CENTRE" });
    const route = (body: unknown) =>
      routeTo(req(`/api/prescriptions/${central.id}/route-to`, ops, "POST", body), at({ id: central.id }));
    expect((await route({ recipientId: otherPharmacy.partnerId })).status).toBe(409);
    expect((await prisma.prescription.findUniqueOrThrow({ where: { id: central.id } })).pharmacyId).toBeNull();
  });

  it("tells the patient nothing when the pharmacy records what the driver already brought", async () => {
    const o = await order();
    const p = await prescription({ orderId: o.id, pharmacyId: pharmacy.partnerId, routeVia: "DIRECT", status: "preparing" });
    const heard = () => prisma.notification.count({ where: { userId: patient.userId } });
    const before = await heard();
    for (const body of [{ status: "ready" }, { status: "delivered", pharmacistName: "صيدلي الاختبار" }]) {
      const r = await read(await movePrescription(req(`/api/prescriptions/${p.id}`, pharmacy, "PATCH", body), at({ id: p.id })));
      expect(r.status, JSON.stringify(r)).toBe(200);
    }
    expect(await heard()).toBe(before);
  });

  it("is not stopped by the finished visit it was written in", async () => {
    const visit = await order({ serviceType: "IN_PERSON_CONSULT" });
    const p = await prescription({ orderId: visit.id });
    expect((await choose(p.id)).status).toBe(200);
  });
});

describe("a visit changed or cancelled (doctor-10, security-7)", () => {
  const visit = () =>
    prisma.appointment.create({
      data: { doctorId: doctor.doctorProfileId!, patientId: patient.userId, date: new Date(Date.now() + 5 * DAY), time: "12:00" },
    });
  const patch = async (by: Who, id: string, body: unknown) =>
    read(await moveAppointment(req(`/api/appointments/${id}`, by, "PATCH", body), at({ id })));

  it("takes neither a type nor a complex", async () => {
    const a = await visit();
    expect((await patch(doctor, a.id, { type: "ONLINE" })).status).toBe(400);
    expect((await patch(doctor, a.id, { complexId: "أي نص" })).status).toBe(400);
    expect(await prisma.appointment.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ type: a.type, complexId: null });
  });

  it("tells the patient who cancelled it", async () => {
    for (const [by, reason] of [[ops, "ألغى مركز الاتصال الموعد"], [doctor, "ألغى الطبيب الموعد"]] as const) {
      const o = await order({ serviceType: "IN_PERSON_CONSULT", status: "ASSIGNED", assignedDoctorId: doctor.partnerId });
      const a = await visit();
      await prisma.appointment.update({ where: { id: a.id }, data: { orderId: o.id } });
      expect((await patch(by, a.id, { status: "cancelled" })).status).toBe(200);
      expect(await prisma.notification.count({ where: { userId: patient.userId, body: { contains: reason } } }), reason).toBe(1);
    }
  });
});
