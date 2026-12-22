import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { tellSectionBooked } from "@/server/services/order-dispatch";
import { recordPartnerTransfer } from "@/server/services/partner-wallet";
import { dispensingNotice, moveDispensing } from "@/server/services/prescription-flow";
import { actOnIncoming } from "@/server/services/incoming-work";

/**
 * Whoever holds the work hears what happened to it. A patient cancelled and the
 * nurse who had said «موافق», the lab, and the employee on the order were told
 * nothing; a section was not told of a booking, nor a partner of a payout.
 *
 * On accounts this file creates, removed at the end.
 */

type Role = "PATIENT" | "NURSE" | "LAB" | "PHARMACY" | "DOCTOR" | "OPERATIONS";
type Who = { userId: string; partnerId: string; token: string; doctorId: string };
const tag = `t-told-${Date.now()}`;
const who = {} as Record<Role, Who>;
const orderIds: string[] = [];

async function make(role: Role): Promise<Who> {
  const provider = role !== "PATIENT" && role !== "OPERATIONS";
  const u = await prisma.user.create({
    data: {
      email: `${tag}-${role}@local.test`,
      name: `${tag} ${role}`,
      role,
      ...(provider
        ? { partner: { create: { type: role, name: `${tag} ${role}`, phone: "0", status: "ACTIVE", wallet: { create: {} } } } }
        : {}),
      ...(role === "DOCTOR" ? { doctorProfile: { create: {} } } : {}),
    } as never,
    include: { partner: true, doctorProfile: true },
  });
  return {
    userId: u.id,
    partnerId: u.partner?.id ?? "",
    doctorId: u.doctorProfile?.id ?? "",
    token: await signAccessToken({ sub: u.id, role, partnerId: u.partner?.id ?? null, doctorProfileId: u.doctorProfile?.id ?? null }),
  };
}

const req = (url: string, token: string, method = "GET") =>
  new NextRequest(`http://localhost${url}`, { method, headers: { authorization: `Bearer ${token}` } });

async function order(extra: Record<string, unknown>, steps = [1, 2, 3]) {
  const o = await prisma.order.create({
    data: {
      orderNumber: `${tag}-${orderIds.length}`,
      patientId: who.PATIENT.userId,
      patientName: "اختبار الإشعار",
      patientPhone: "9647700000123",
      serviceType: "NURSING",
      status: "ASSIGNED",
      source: "DIRECT",
      timeline: { create: steps.map((step) => ({ step, title: `خطوة ${step}`, completedAt: new Date() })) },
      ...extra,
    } as never,
  });
  orderIds.push(o.id);
  return o;
}

async function cancel(id: string) {
  const { POST } = await import("@/app/api/v1/me/bookings/[id]/cancel/route");
  return POST(req(`/api/v1/me/bookings/${id}/cancel`, who.PATIENT.token, "POST"), { params: Promise.resolve({ id }) } as never);
}

const told = async (role: Role) =>
  (await prisma.notification.findMany({ where: { userId: who[role].userId }, orderBy: { createdAt: "asc" } })).map((n) => n.title);
const quiet = () => prisma.notification.deleteMany({ where: { userId: { in: Object.values(who).map((w) => w.userId) } } });

beforeAll(async () => {
  for (const role of ["PATIENT", "NURSE", "LAB", "PHARMACY", "DOCTOR", "OPERATIONS"] as const) who[role] = await make(role);
});

afterAll(async () => {
  const users = { in: Object.values(who).map((w) => w.userId) };
  const partners = { in: Object.values(who).map((w) => w.partnerId).filter(Boolean) };
  await prisma.notification.deleteMany({ where: { userId: users } });
  await prisma.activityLog.deleteMany({ where: { userId: users } });
  await prisma.incomingWork.deleteMany({ where: { partnerId: partners } });
  await prisma.prescription.deleteMany({ where: { patientId: users } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.transaction.deleteMany({ where: { wallet: { partnerId: partners } } });
  await prisma.wallet.deleteMany({ where: { partnerId: partners } });
  await prisma.doctorProfile.deleteMany({ where: { userId: users } });
  await prisma.partner.deleteMany({ where: { id: partners } });
  await prisma.user.deleteMany({ where: { id: users } });
});

describe("a patient cancels", () => {
  const TITLE = "ألغى المريض طلباً كان لديك";

  it("tells the nurse it was sent to and the employee on it, once each", async () => {
    await quiet();
    const o = await order({ assignedNurseId: who.NURSE.partnerId, operationsEmployeeId: who.OPERATIONS.userId });
    expect((await cancel(o.id)).status).toBe(200);
    expect(await told("NURSE")).toEqual([TITLE]);
    expect(await told("OPERATIONS")).toEqual([TITLE]);
    // Pressed again, nothing more is said.
    expect((await cancel(o.id)).status).toBe(200);
    expect(await told("NURSE")).toEqual([TITLE]);
  });

  it("does not tell a nurse of an order she was never sent", async () => {
    await quiet();
    const o = await order({ assignedNurseId: who.NURSE.partnerId, status: "NEW" }, [1]);
    expect((await cancel(o.id)).status).toBe(200);
    expect(await told("NURSE")).toEqual([]);
  });

  it("tells the lab, and sends the doctor's request that opened it back to be placed", async () => {
    await quiet();
    const rx = await prisma.prescription.create({
      data: {
        doctorId: who.DOCTOR.doctorId,
        patientId: who.PATIENT.userId,
        kind: "LAB",
        recipientId: who.LAB.partnerId,
        status: "preparing",
        medications: [],
      } as never,
    });
    const o = await order({ serviceType: "LAB_TEST", assignedLabId: who.LAB.partnerId, intake: { fromPrescriptionId: rx.id } });
    await prisma.prescription.update({ where: { id: rx.id }, data: { orderId: o.id } });
    expect((await cancel(o.id)).status).toBe(200);
    expect(await told("LAB")).toEqual([TITLE]);
    const after = await prisma.prescription.findUniqueOrThrow({ where: { id: rx.id } });
    expect(after).toMatchObject({ orderId: null, recipientId: null, status: "new", routeVia: "CALL_CENTRE" });
  });
});

describe("the other notices nobody sent", () => {
  it("a section hears of a booking; a nurse waits for the call centre", async () => {
    await quiet();
    const lab = await order({ serviceType: "LAB_TEST", assignedLabId: who.LAB.partnerId, status: "NEW" }, [1]);
    const visit = await order({ assignedNurseId: who.NURSE.partnerId, status: "NEW" }, [1]);
    await tellSectionBooked(lab.id);
    await tellSectionBooked(visit.id);
    expect(await told("LAB")).toEqual(["طلب جديد من مريض"]);
    expect(await told("NURSE")).toEqual([]);
  });

  it("a payout is told once, however often the form is sent", async () => {
    await quiet();
    const base = { partnerId: who.NURSE.partnerId, adminId: who.OPERATIONS.userId };
    await recordPartnerTransfer({ ...base, type: "CREDIT", amount: 5000 });
    const pay = { ...base, type: "DEBIT" as const, amount: 2000, key: `${tag}-key` };
    await recordPartnerTransfer(pay);
    await recordPartnerTransfer(pay);
    expect(await told("NURSE")).toEqual(["أُضيف رصيد إلى محفظتك", "حُوّلت إليك مستحقاتك"]);
  });

  it("a prescription sent out for delivery is not said to be in the patient's hands", async () => {
    await quiet();
    for (const wantsDelivery of [true, false]) {
      const rx = await prisma.prescription.create({
        data: {
          doctorId: who.DOCTOR.doctorId,
          patientId: who.PATIENT.userId,
          pharmacyId: who.PHARMACY.partnerId,
          status: "delivered",
          medications: [],
          wantsDelivery,
        } as never,
      });
      await dispensingNotice([rx.id], "delivered");
    }
    expect(await told("PATIENT")).toEqual(["خرجت وصفتك من الصيدلية — بانتظار التوصيل", "سُلّمت وصفتك"]);
  });
});

describe("the orders search", () => {
  it("does not confirm a phone to a nurse who has not said «موافق»", async () => {
    const o = await order({ assignedNurseId: who.NURSE.partnerId });
    const { GET } = await import("@/app/api/orders/route");
    const find = async () => {
      const res = await GET(req("/api/orders?q=7700000123", who.NURSE.token), {} as never);
      return ((await res.json()).data as { id: string }[]).some((r) => r.id === o.id);
    };
    expect(await find()).toBe(false);
    await prisma.incomingWork.create({
      data: { partnerId: who.NURSE.partnerId, sourceType: "order", sourceId: o.id, receivedAt: new Date(), receivedById: who.NURSE.userId },
    });
    expect(await find()).toBe(true);
  });
});

describe("a section turns down what the call centre sent it", () => {
  const as = (role: "LAB" | "PHARMACY") => ({ userId: who[role].userId, role, partnerId: who[role].partnerId }) as never;
  const request = (extra: Record<string, unknown>) =>
    prisma.prescription.create({
      data: {
        doctorId: who.DOCTOR.doctorId,
        patientId: who.PATIENT.userId,
        status: "new",
        medications: [],
        routeVia: "CALL_CENTRE",
        routedAt: new Date(),
        routedById: who.OPERATIONS.userId,
        ...extra,
      } as never,
    });

  it("tells the patient once, as well as the employee who placed it", async () => {
    await quiet();
    const rx = await request({ kind: "LAB", recipientId: who.LAB.partnerId, details: { tests: ["CBC"] } });
    await actOnIncoming(as("LAB"), "prescription", rx.id, { action: "reject", reason: "busy" });
    expect(await told("PATIENT")).toEqual(["اعتذر المختبر عن طلب تحاليلك"]);
    expect(await told("OPERATIONS")).toEqual(["رُفض طلب تحاليل مختبرية — وجّهه لجهة أخرى"]);
    // Back in «طلبات الأطباء», placed with nobody.
    expect(await prisma.prescription.findUniqueOrThrow({ where: { id: rx.id } })).toMatchObject({
      recipientId: null,
      routedAt: null,
      status: "new",
    });
  });

  it("names the pharmacy to the patient, never the reason it gave", async () => {
    await quiet();
    const rx = await request({ kind: "PHARMACY", pharmacyId: who.PHARMACY.partnerId });
    await actOnIncoming(as("PHARMACY"), "prescription", rx.id, { action: "reject", reason: "other", note: "سبب داخلي" });
    const [notice] = await prisma.notification.findMany({ where: { userId: who.PATIENT.userId } });
    expect(notice.title).toBe("اعتذرت الصيدلية عن وصفتك");
    expect(notice.body).toContain(`${tag} PHARMACY`);
    expect(notice.body).not.toContain("سبب داخلي");
  });
});

describe("an order on hold and the medicine linked to it", () => {
  const pharmacist = () => ({ userId: who.PHARMACY.userId, role: "PHARMACY", partnerId: who.PHARMACY.partnerId }) as never;
  const medicine = async (extra: Record<string, unknown>) => {
    const o = await order({ status: "DELAYED", ...extra });
    return prisma.prescription.create({
      data: {
        doctorId: who.DOCTOR.doctorId,
        patientId: who.PATIENT.userId,
        kind: "PHARMACY",
        pharmacyId: who.PHARMACY.partnerId,
        status: "preparing",
        medications: [],
        orderId: o.id,
      } as never,
    });
  };
  const statusOf = async (id: string) => (await prisma.prescription.findUniqueOrThrow({ where: { id } })).status;

  it("the visit it was written at does not stop the pharmacy, on either screen", async () => {
    const a = await medicine({ serviceType: "IN_PERSON_CONSULT" });
    await actOnIncoming(pharmacist(), "prescription", a.id, { action: "prepare" });
    expect(await statusOf(a.id)).toBe("ready");
    const b = await medicine({ serviceType: "IN_PERSON_CONSULT" });
    await moveDispensing(pharmacist(), b.id, { status: "ready" });
    expect(await statusOf(b.id)).toBe("ready");
  });

  it("its own delivery order does, on الوصفات as on the incoming table", async () => {
    const rx = await medicine({ serviceType: "MEDICINE_DELIVERY", assignedPharmacyId: who.PHARMACY.partnerId });
    await expect(moveDispensing(pharmacist(), rx.id, { status: "ready" })).rejects.toThrow("معلّق");
    await expect(actOnIncoming(pharmacist(), "order", rx.orderId!, { action: "prepare" })).rejects.toThrow("معلّق");
    expect(await statusOf(rx.id)).toBe("preparing");
  });
});
