import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { archiveBlockers } from "@/server/services/partner-admin";
import { NOTICE_SCREENS } from "@/lib/choices";

/** Archiving a partner, deleting a patient, and what an offer's owner is told. */

const stamp = Date.now();
const userIds: string[] = [];
const orderIds: string[] = [];
let admin: string;
let clinician: string;
let patient: string;
let complexId: string;
let sender: string;
const DAY = 86_400_000;
const soon = () => new Date(Date.now() + 5 * DAY);
const past = () => new Date(Date.now() - DAY);

const req = (path: string, token: string, method = "GET", body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const at = (id: string) => ({ params: Promise.resolve({ id }) }) as never;

let n = 0;
async function user(role: string, partner?: string) {
  const phone = `9647${String(stamp + ++n).slice(-9)}`;
  const u = await prisma.user.create({
    data: {
      name: `اختبار المالك ${n}`,
      phone,
      role,
      ...(role === "DOCTOR" ? { doctorProfile: { create: {} } } : {}),
      ...(partner ? { partner: { create: { type: partner, name: `شريك ${n}`, phone, status: "ACTIVE" } } } : {}),
    } as never,
    select: { id: true, partner: { select: { id: true } }, doctorProfile: { select: { id: true } } },
  });
  userIds.push(u.id);
  return { id: u.id, partnerId: u.partner?.id ?? "", doctorId: u.doctorProfile?.id ?? "" };
}

beforeAll(async () => {
  const boss = await prisma.user.findFirstOrThrow({ where: { role: "SUPER_ADMIN", isActive: true, deletedAt: null }, orderBy: { id: "asc" } });
  admin = await signAccessToken({ sub: boss.id, role: "SUPER_ADMIN", partnerId: null, doctorProfileId: null });
  patient = (await user("PATIENT")).id;
  const s = await user("DOCTOR", "DOCTOR");
  sender = s.partnerId;
  clinician = await signAccessToken({ sub: s.id, role: "DOCTOR", partnerId: s.partnerId, doctorProfileId: s.doctorId });
  complexId = (await prisma.medicalComplex.findFirstOrThrow({ orderBy: { id: "asc" }, select: { id: true } })).id;
});

afterAll(async () => {
  const partners = (await prisma.partner.findMany({ where: { userId: { in: userIds } }, select: { id: true } })).map((p) => p.id);
  await prisma.complexReferral.deleteMany({ where: { fromPartnerId: { in: partners } } });
  await prisma.prescription.deleteMany({ where: { patientId: { in: userIds } } });
  await prisma.appointment.deleteMany({ where: { patientId: { in: userIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.campaign.deleteMany({ where: { partnerId: { in: partners } } });
  await prisma.activityLog.deleteMany({ where: { entityId: { in: [...userIds, ...partners] } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe("what keeps a partner from the archive (owner-1)", () => {
  it("a doctor's visit to come, and not a past, a cancelled or an order's one", async () => {
    const d = await user("DOCTOR", "DOCTOR");
    const visit = (data: Record<string, unknown>) =>
      prisma.appointment.create({ data: { doctorId: d.doctorId, patientId: patient, date: soon(), time: "10:00", ...data } as never });
    await visit({ date: past() });
    await visit({ time: "11:00", status: "cancelled" });
    const o = await prisma.order.create({
      data: { patientId: patient, patientName: "x", patientPhone: "9647800009971", serviceType: "IN_PERSON_CONSULT", status: "ASSIGNED", assignedDoctorId: d.partnerId },
    });
    orderIds.push(o.id);
    await visit({ time: "12:00", orderId: o.id });
    expect(await archiveBlockers(d.partnerId)).toEqual(["طلبات جارية: 1"]);
    await visit({ time: "13:00" });
    expect(await archiveBlockers(d.partnerId)).toEqual(["طلبات جارية: 1", "مواعيد قادمة: 1"]);

    const { DELETE } = await import("@/app/api/partners/[id]/route");
    const res = await DELETE(req(`/api/partners/${d.partnerId}`, admin, "DELETE"), at(d.partnerId));
    expect(res.status).toBe(422);
  });

  it("a prescription still valid, not one that expired where it stood", async () => {
    const p = await user("PHARMACY", "PHARMACY");
    const doctorId = (await prisma.doctorProfile.findFirstOrThrow({ where: { user: { partner: { is: { id: sender } } } } })).id;
    const paper = (status: string, expiresAt: Date | null) =>
      prisma.prescription.create({ data: { doctorId, patientId: patient, pharmacyId: p.partnerId, status, expiresAt, medications: [] } as never });
    await paper("preparing", past());
    await paper("delivered", soon());
    expect(await archiveBlockers(p.partnerId)).toEqual([]);
    await paper("preparing", soon());
    await paper("new", null);
    expect(await archiveBlockers(p.partnerId)).toEqual(["وصفات وطلبات مفتوحة: 2"]);
  });

  it("a referral it can still answer, and one it has received whatever its date", async () => {
    const l = await user("LAB", "LAB");
    const refer = (status: string, expiresAt: Date) =>
      prisma.complexReferral.create({
        data: { complexId, fromPartnerId: sender, toPartnerId: l.partnerId, patientId: patient, patientName: "x", patientPhone: "9647800009971", kind: "LAB", title: "اختبار", status, expiresAt } as never,
      });
    await refer("sent", past());
    await refer("completed", soon());
    expect(await archiveBlockers(l.partnerId)).toEqual([]);
    await refer("sent", soon());
    await refer("received", past());
    expect(await archiveBlockers(l.partnerId)).toEqual(["إحالات مفتوحة: 2"]);
  });
});

describe("deleting a patient (owner-6)", () => {
  const remove = async (id: string) => {
    const { DELETE } = await import("@/app/api/users/[id]/route");
    return DELETE(req(`/api/users/${id}`, admin, "DELETE"), at(id));
  };

  it("waits for their open orders and visits, each counted once", async () => {
    const p = await user("PATIENT");
    const doctorId = (await prisma.doctorProfile.findFirstOrThrow({ where: { user: { partner: { is: { id: sender } } } } })).id;
    const o = await prisma.order.create({ data: { patientId: p.id, patientName: "x", patientPhone: "9647800009971", serviceType: "NURSING", status: "NEW" } });
    orderIds.push(o.id);
    const visit = (data: Record<string, unknown>) =>
      prisma.appointment.create({ data: { doctorId, patientId: p.id, date: soon(), time: "09:00", ...data } as never });
    await visit({ orderId: o.id });
    const alone = await visit({ time: "09:30" });
    await visit({ time: "08:00", date: past() });

    const refused = await remove(p.id);
    expect(refused.status).toBe(422);
    expect((await refused.json()).error).toBe("للمريض طلبات أو مواعيد مفتوحة: 2 — ألغها أولاً");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: p.id } })).deletedAt).toBeNull();

    await prisma.order.update({ where: { id: o.id }, data: { status: "CANCELLED" } });
    await prisma.appointment.update({ where: { id: alone.id }, data: { status: "cancelled" } });
    expect((await remove(p.id)).status).toBe(200);
  });
});

describe("a provider is told what was decided about their offer (doctor-7)", () => {
  it("approved, rejected with its reason, and deleted — but not merely edited", async () => {
    const d = await user("DOCTOR", "DOCTOR");
    const c = await prisma.campaign.create({
      data: { name: "خصم الكشف", discountType: "PERCENTAGE", discountValue: 20, startDate: past(), endDate: soon(), partnerId: d.partnerId, status: "PENDING", targetServices: ["IN_PERSON_CONSULT"] },
    });
    const { PUT, DELETE } = await import("@/app/api/campaigns/[id]/route");
    const put = async (body: unknown) => expect((await PUT(req(`/api/campaigns/${c.id}`, admin, "PUT", body), at(c.id))).status).toBe(200);
    const notices = () => prisma.notification.findMany({ where: { userId: d.id }, orderBy: { createdAt: "asc" }, select: { title: true, body: true, type: true } });

    await put({ description: "وصف" });
    expect(await notices()).toEqual([]);
    await put({ status: "APPROVED" });
    await put({ status: "REJECTED", reviewNote: "السعر غير صحيح" });
    expect((await DELETE(req(`/api/campaigns/${c.id}`, admin, "DELETE"), at(c.id))).status).toBe(200);
    expect(await notices()).toEqual([
      { title: "وافقت الإدارة على عرضك", body: "خصم الكشف", type: "offer" },
      { title: "رُفض عرضك", body: "خصم الكشف — السعر غير صحيح", type: "offer" },
      { title: "حذفت الإدارة عرضك", body: "خصم الكشف", type: "offer" },
    ]);
    expect(NOTICE_SCREENS.offer).toBe("/dashboard/offers");
    await prisma.activityLog.deleteMany({ where: { entityId: c.id } });
  });
});

describe("the platform's volumes (security-9)", () => {
  it("are read by its own staff only", async () => {
    const { GET } = await import("@/app/api/governorates/[id]/route");
    const g = await prisma.governorate.findFirstOrThrow({ orderBy: { id: "asc" } });
    const read = async (token: string) => (await (await GET(req(`/api/governorates/${g.id}`, token), at(g.id))).json()).data;
    expect((await read(admin))._count).toBeDefined();
    const seen = await read(clinician);
    expect(seen.name).toBe(g.name);
    expect(seen._count).toBeUndefined();
  });
});
