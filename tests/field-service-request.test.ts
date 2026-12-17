import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * #31 — «طلب توجيه خدمة إلى التطبيق»: a doctor asks for a field service; the
 * call centre turns it into an order for the nearest field worker. The call
 * centre could only mark such a request «تمت المعالجة» — no order was made, so
 * no nurse or driver ever received it.
 */

let ops: string | null = null;
let rx: { id: string; patientId: string } | null = null;
const orderIds: string[] = [];

const call = (id: string, body: unknown) =>
  import("@/app/api/prescriptions/[id]/route-to/route").then(({ POST }) =>
    POST(
      new NextRequest(`http://localhost/api/prescriptions/${id}/route-to`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ops}` },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id }) } as never
    )
  );

beforeAll(async () => {
  const o = await prisma.user.findFirst({ where: { role: "OPERATIONS", isActive: true, deletedAt: null } });
  const doctor = await prisma.doctorProfile.findFirst({ select: { id: true } });
  const patient = await prisma.user.findFirst({
    where: { role: "PATIENT", isActive: true, deletedAt: null, name: { not: null }, phone: { not: null } },
  });
  if (!o || !doctor || !patient) return;
  ops = await signAccessToken({ sub: o.id, role: "OPERATIONS", partnerId: null, doctorProfileId: null });
  rx = await prisma.prescription.create({
    data: {
      doctorId: doctor.id,
      patientId: patient.id,
      kind: "OTHER",
      status: "new",
      routeVia: "CALL_CENTRE",
      sentAt: new Date(),
      details: { title: "تضميد جرح", instructions: "مرتين يومياً لمدة أسبوع", service: "NURSING" },
    },
    select: { id: true, patientId: true },
  });
});

afterAll(async () => {
  if (rx) await prisma.prescription.delete({ where: { id: rx.id } }).catch(() => undefined);
  if (orderIds.length) {
    await prisma.orderTimeline.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  }
});

describe("a doctor's field-service request (#31)", () => {
  it("becomes one NURSING order for the patient, once", async () => {
    if (!ops || !rx) return console.warn("SKIP: fixtures missing");
    const res = await call(rx.id, { createOrder: true });
    expect(res.status).toBe(200);
    const { orderNumber } = (await res.json()).data;
    expect(orderNumber).toMatch(/^WR-\d{4,}$/);

    const order = await prisma.order.findUniqueOrThrow({ where: { orderNumber } });
    orderIds.push(order.id);
    expect(order.serviceType).toBe("NURSING");
    expect(order.status).toBe("NEW");
    expect(order.patientId).toBe(rx.patientId);
    expect(order.notes).toContain("تضميد جرح");

    const after = await prisma.prescription.findUniqueOrThrow({ where: { id: rx.id } });
    expect(after.orderId).toBe(order.id);
    expect(after.routedAt).not.toBeNull();

    // A second press makes nothing more.
    expect((await call(rx.id, { createOrder: true })).status).toBe(409);
    expect(await prisma.order.count({ where: { notes: { contains: "تضميد جرح" }, patientId: rx.patientId, id: { not: order.id }, createdAt: { gte: order.createdAt } } })).toBe(0);
  });
});
