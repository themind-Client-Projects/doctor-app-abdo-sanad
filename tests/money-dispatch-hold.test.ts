import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { priceOrder } from "@/server/services/orders";
import { assignProvider, holdOrder, resumeOrder } from "@/server/services/order-dispatch";
import { bookableDoctor } from "./helpers-slot";

/**
 * What assigning may not do by itself: lift a hold, re-price work under way, or
 * leave the visit printing another fee than its order.
 */

const stamp = Date.now();
const orderIds: string[] = [];
let ops: string;
let patient: string;
let nurses: { id: string; userId: string }[];
let lab: { id: string; userId: string };
const by = () => ({ actorId: ops });
const why = { reason: "بانتظار تأكيد عنوانك", note: null };

async function order(data: Record<string, unknown>, steps: number[]) {
  const o = await prisma.order.create({
    data: {
      patientId: patient,
      patientName: "اختبار التعليق",
      patientPhone: "9647800009981",
      serviceType: "NURSING",
      source: "DIRECT",
      timeline: { create: steps.map((step) => ({ step, title: `خطوة ${step}`, completedAt: new Date() })) },
      ...data,
    } as never,
  });
  orderIds.push(o.id);
  return o.id;
}
const status = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
const total = async (id: string) =>
  Number((await prisma.order.findUniqueOrThrow({ where: { id }, select: { totalAmount: true } })).totalAmount);
const lastNotice = (userId: string) =>
  prisma.notification.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: "desc" }, select: { title: true, body: true } });

beforeAll(async () => {
  ops = (await prisma.user.create({ data: { name: "موظف التعليق", phone: `test-hold-${stamp}`, role: "OPERATIONS" } })).id;
  patient = (await prisma.user.create({ data: { name: "اختبار التعليق", phone: `9647${String(stamp).slice(-9)}`, role: "PATIENT" } })).id;
  const live = { status: "ACTIVE", deletedAt: null, user: { isActive: true, deletedAt: null } } as const;
  nurses = await prisma.partner.findMany({ where: { type: "NURSE", ...live }, orderBy: { id: "asc" }, select: { id: true, userId: true }, take: 2 });
  lab = await prisma.partner.findFirstOrThrow({ where: { type: "LAB", ...live }, orderBy: { id: "asc" }, select: { id: true, userId: true } });
});

afterAll(async () => {
  await prisma.incomingWork.deleteMany({ where: { sourceId: { in: orderIds } } });
  await prisma.appointment.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.activityLog.deleteMany({ where: { OR: [{ entityId: { in: orderIds } }, { userId: ops }] } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.user.deleteMany({ where: { id: { in: [ops, patient] } } });
});

describe("a held order stays held (field_ops-2)", () => {
  it("when a lab joins its nurse, who then resumes where she was", async () => {
    const id = await order(
      { serviceType: "HOME_BLOOD_DRAW", status: "IN_TRANSIT", assignedNurseId: nurses[0].id, totalAmount: 9_000 },
      [1, 2, 3, 5]
    );
    await holdOrder({ orderId: id, ...by(), ...why });
    const answer = await assignProvider({ orderId: id, role: "LAB", partnerId: lab.id, ...by(), confirmMismatch: true });
    expect(answer).toMatchObject({ status: "DELAYED", held: true });
    expect((await lastNotice(lab.userId)).title).toBe("أُسند إليك طلب معلّق — انتظر استئنافه");
    expect((await lastNotice(patient)).body).toContain("الطلب ما زال معلّقاً");
    await resumeOrder({ orderId: id, ...by() });
    expect(await status(id)).toBe("IN_TRANSIT");
  });

  it("and a new nurse resumes at the beginning, not at the old one's «في الطريق»", async () => {
    const id = await order({ status: "IN_TRANSIT", assignedNurseId: nurses[0].id, totalAmount: 9_000 }, [1, 2, 3, 5]);
    await holdOrder({ orderId: id, ...by(), ...why });
    await assignProvider({ orderId: id, role: "NURSE", partnerId: nurses[1].id, ...by(), confirmMismatch: true });
    expect(await status(id)).toBe("DELAYED");
    await resumeOrder({ orderId: id, ...by() });
    expect(await status(id)).toBe("ASSIGNED");
  });

  it("and one held before anybody had it resumes with whoever was given it", async () => {
    const id = await order({ status: "ACCEPTED", totalAmount: 9_000 }, [1, 2]);
    await holdOrder({ orderId: id, ...by(), ...why });
    await assignProvider({ orderId: id, role: "NURSE", partnerId: nurses[0].id, ...by(), confirmMismatch: true });
    expect(await status(id)).toBe("DELAYED");
    await resumeOrder({ orderId: id, ...by() });
    expect(await status(id)).toBe("ASSIGNED");
  });

  it("while an order that is not held is assigned as before", async () => {
    const id = await order({ status: "ACCEPTED", totalAmount: 9_000 }, [1, 2]);
    expect(await assignProvider({ orderId: id, role: "NURSE", partnerId: nurses[0].id, ...by(), confirmMismatch: true })).toMatchObject({
      status: "ASSIGNED",
      held: false,
    });
  });
});

describe("the agreed price of work under way (field_ops-4)", () => {
  // The lab takes the payer's place from the nurse; 1,111 is nobody's price.
  it.each([
    ["on the way", false],
    ["held on the way", true],
  ])("is kept when a lab joins it %s", async (_label, hold) => {
    const id = await order(
      { serviceType: "HOME_BLOOD_DRAW", status: "IN_TRANSIT", assignedNurseId: nurses[0].id, totalAmount: 1_111 },
      [1, 2, 3, 5]
    );
    if (hold) await holdOrder({ orderId: id, ...by(), ...why });
    const answer = await assignProvider({ orderId: id, role: "LAB", partnerId: lab.id, ...by(), confirmMismatch: true });
    // Nor is the employee warned of a price that is there and rightly fixed.
    expect(answer.pricingError).toBeNull();
    expect(await total(id)).toBe(1_111);
  });

  it("is asked again of the new payer when it was held before anybody set out", async () => {
    const id = await order(
      { serviceType: "HOME_BLOOD_DRAW", status: "ASSIGNED", assignedNurseId: nurses[0].id, totalAmount: 1_111 },
      [1, 2, 3]
    );
    await holdOrder({ orderId: id, ...by(), ...why });
    const answer = await assignProvider({ orderId: id, role: "LAB", partnerId: lab.id, ...by(), confirmMismatch: true });
    expect(answer).toMatchObject({ pricingError: null, held: true });
    expect(await total(id)).not.toBe(1_111);
  });

  it("while one under way that never had a price gets its first", async () => {
    const id = await order({ serviceType: "HOME_BLOOD_DRAW", status: "IN_TRANSIT", assignedNurseId: nurses[0].id }, [1, 2, 3, 5]);
    const answer = await assignProvider({ orderId: id, role: "LAB", partnerId: lab.id, ...by(), confirmMismatch: true });
    expect(answer.pricingError).toBeNull();
    expect(await total(id)).toBeGreaterThan(0);
  });
});

describe("the visit prints its order's fee (field_ops-1)", () => {
  it("after the order is priced again, and only while the visit is to come", async () => {
    const doctor = await bookableDoctor("IN_PERSON");
    if (!doctor) throw new Error("the seed has no bookable doctor");
    const visit = (orderId: string, time: string, state: string) =>
      prisma.appointment.create({
        data: { doctorId: doctor.doctorId, patientId: patient, orderId, date: new Date(doctor.date), time, status: state, price: 1_111, type: "IN_PERSON" },
      });
    const make = () =>
      order({ serviceType: "IN_PERSON_CONSULT", status: "ASSIGNED", assignedDoctorId: doctor.partnerId, totalAmount: 1_111 }, [1, 2, 3]);
    const [coming, missed] = [await make(), await make()];
    await visit(coming, doctor.times[0], "scheduled");
    await visit(missed, doctor.times[1], "no_show");
    for (const id of [coming, missed]) await priceOrder({ orderId: id });
    const fee = async (orderId: string) => Number((await prisma.appointment.findUniqueOrThrow({ where: { orderId } })).price);
    expect(await total(coming)).not.toBe(1_111);
    expect(await fee(coming)).toBe(await total(coming));
    expect(await fee(missed)).toBe(1_111);
  });

  it("when the same doctor is given the time the order never had", async () => {
    const doctor = await bookableDoctor("IN_PERSON");
    if (!doctor) throw new Error("the seed has no bookable doctor");
    const id = await order(
      { serviceType: "IN_PERSON_CONSULT", status: "ASSIGNED", assignedDoctorId: doctor.partnerId, totalAmount: 1_111 },
      [1, 2, 3]
    );
    await assignProvider({
      orderId: id,
      role: "DOCTOR",
      partnerId: doctor.partnerId,
      slot: { date: new Date(doctor.date), time: doctor.times[2] },
      ...by(),
      confirmMismatch: true,
    } as never);
    const v = await prisma.appointment.findUniqueOrThrow({ where: { orderId: id } });
    expect(Number(v.price)).toBe(await total(id));
  });
});
