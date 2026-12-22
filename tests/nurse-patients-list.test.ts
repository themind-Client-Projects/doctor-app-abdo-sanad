import { afterAll, beforeAll, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * #33 — a nurse learns who an order is for by pressing «موافق». The patients
 * list (the picker behind the referral form) handed over the name, phone and
 * address of every order merely dispatched to them.
 *
 * On a nurse and an order this file creates, and only those are removed.
 */
const tag = `t-nurse-list-${Date.now()}`;
let token: string, userId: string, partnerId: string, orderId: string;

async function list() {
  const { GET } = await import("@/app/api/dashboard/patients/route");
  const req = new NextRequest("http://localhost/api/dashboard/patients", {
    headers: { authorization: `Bearer ${token}` },
  });
  const res = await GET(req, {} as never);
  expect(res.status).toBe(200);
  return (await res.json()).data as { id: string; phone: string | null; address: string | null }[];
}

beforeAll(async () => {
  const u = await prisma.user.create({
    data: {
      email: `${tag}@local.test`,
      name: tag,
      role: "NURSE",
      partner: { create: { type: "NURSE", name: tag, phone: "0", status: "ACTIVE" } },
    },
    select: { id: true, partner: { select: { id: true } } },
  });
  userId = u.id;
  partnerId = u.partner!.id;
  token = await signAccessToken({ sub: userId, role: "NURSE", partnerId, doctorProfileId: null });
  const o = await prisma.order.create({
    data: {
      orderNumber: tag,
      patientId: tag,
      patientName: "اختبار القائمة",
      patientPhone: "9647700000004",
      serviceType: "NURSING",
      status: "ASSIGNED",
      source: "DIRECT",
      area: "الكرادة",
      address: "قرب الجامعة",
      assignedNurseId: partnerId,
    } as never,
  });
  orderId = o.id;
});

afterAll(async () => {
  if (orderId) await prisma.incomingWork.deleteMany({ where: { sourceId: orderId, partnerId } });
  if (orderId) await prisma.order.deleteMany({ where: { id: orderId } });
  if (partnerId) await prisma.partner.deleteMany({ where: { id: partnerId } });
  if (userId) await prisma.user.deleteMany({ where: { id: userId } });
});

it("lists nobody before «موافق», and the patient after it", async () => {
  expect(await list()).toEqual([]);

  await prisma.incomingWork.create({
    data: { partnerId, sourceType: "order", sourceId: orderId, receivedAt: new Date() } as never,
  });
  const after = await list();
  expect(after.map((r) => r.id)).toEqual([tag]);
  expect(after[0].phone).toBe("9647700000004");
});
