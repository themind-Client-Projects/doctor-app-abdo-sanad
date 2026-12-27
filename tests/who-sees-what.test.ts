import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import type { UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * One order carries a nurse, a driver and a lab, and each reads their own part.
 *
 * `/api/orders` handed all three the ids of the others, and gave the driver the
 * patient's «الحالة الصحية». The files of a patient went to a driver too, when
 * he and the doctor who uploaded them were in one complex.
 */

type Who = { userId: string; partnerId: string; token: string };

const TAG = "who-sees-what";
let nurse: Who;
let driver: Who;
let lab: Who;
let orderId = "";
let patientId = "";

async function who(role: UserRole): Promise<Who> {
  const u = await prisma.user.findFirstOrThrow({
    where: { role, deletedAt: null, isActive: true, partner: { deletedAt: null, status: "ACTIVE" } },
    select: { id: true, role: true, partner: { select: { id: true } } },
  });
  const partnerId = u.partner!.id;
  return {
    userId: u.id,
    partnerId,
    token: await signAccessToken({ sub: u.id, role: u.role, partnerId, doctorProfileId: null }),
  };
}

const req = (url: string, token: string) =>
  new NextRequest(`http://localhost${url}`, { headers: { authorization: `Bearer ${token}` } });

async function detail(token: string) {
  const { GET } = await import("@/app/api/orders/[id]/route");
  const res = await GET(req(`/api/orders/${orderId}`, token), { params: Promise.resolve({ id: orderId }) });
  expect(res.status).toBe(200);
  return (await res.json()).data as Record<string, unknown>;
}

async function listed(token: string) {
  const { GET } = await import("@/app/api/orders/route");
  const res = await GET(req("/api/orders?limit=100", token), {} as never);
  return ((await res.json()).data as Record<string, unknown>[]).find((o) => o.id === orderId)!;
}

beforeAll(async () => {
  [nurse, driver, lab] = [await who("NURSE"), await who("DRIVER"), await who("LAB")];
  const patient = await prisma.user.findFirstOrThrow({ where: { role: "PATIENT", deletedAt: null }, select: { id: true } });
  patientId = patient.id;
  const order = await prisma.order.create({
    data: {
      patientId,
      patientName: TAG,
      patientPhone: "9647800000000",
      serviceType: "NURSING",
      status: "ARRIVED",
      assignedNurseId: nurse.partnerId,
      assignedDriverId: driver.partnerId,
      assignedLabId: lab.partnerId,
      intake: { healthStatus: "سكري", careNeeds: "تغيير ضماد", vehicleType: "تكسي" },
      timeline: {
        create: [
          { step: 5, title: "في الطريق", completedAt: new Date(), completedBy: nurse.userId },
          { step: 6, title: "وصل", completedAt: new Date(), completedBy: driver.userId },
        ],
      },
    },
    select: { id: true },
  });
  orderId = order.id;
});

afterAll(async () => {
  await prisma.storedFile.deleteMany({ where: { storageKey: TAG } });
  await prisma.order.deleteMany({ where: { patientName: TAG } });
});

describe("a shared order", () => {
  it("shows a provider their own slot and nobody else's", async () => {
    for (const read of [detail, listed]) {
      const asLab = await read(lab.token);
      expect(asLab.assignedLabId).toBe(lab.partnerId);
      expect([asLab.assignedNurseId, asLab.assignedDriverId, asLab.operationsEmployeeId]).toEqual([null, null, null]);
    }
  });

  it("gives the nurse the patient's form and the driver only the trip's part of it", async () => {
    for (const read of [detail, listed]) {
      expect((await read(nurse.token)).intake).toMatchObject({ healthStatus: "سكري", careNeeds: "تغيير ضماد" });
      expect((await read(driver.token)).intake).toEqual({ vehicleType: "تكسي" });
    }
    const { GET } = await import("@/app/api/field-work/route");
    const jobs = (await (await GET(req("/api/field-work?tab=current", driver.token), {} as never)).json()).data as {
      id: string;
      intake: unknown;
    }[];
    expect(jobs.find((j) => j.id === orderId)?.intake).toEqual({ vehicleType: "تكسي" });
  });
});

describe("a patient's files", () => {
  it("are never a driver's, even one in the uploader's complex who holds the patient", async () => {
    const doctor = await who("DOCTOR");
    const complex = await prisma.medicalComplex.findFirstOrThrow({
      where: { deletedAt: null, partnerId: { notIn: [driver.partnerId, doctor.partnerId] } },
      select: { id: true },
    });
    // The rule asks where the UPLOADER is, so the two of them are colleagues here.
    const ids = [driver.partnerId, doctor.partnerId];
    const before = await prisma.partner.findMany({ where: { id: { in: ids } }, select: { id: true, complexId: true } });
    await prisma.partner.updateMany({ where: { id: { in: ids } }, data: { complexId: complex.id } });
    try {
      await prisma.storedFile.create({
        data: {
          storageKey: TAG, purpose: "PATIENT_FILE", name: "تقرير", contentType: "application/pdf", size: 10,
          uploadedById: doctor.userId, patientId, status: "APPROVED",
        },
      });
      const { GET } = await import("@/app/api/patients/[id]/files/route");
      const res = await GET(req(`/api/patients/${patientId}/files`, driver.token), { params: Promise.resolve({ id: patientId }) });
      expect((await res.json()).data.files).toEqual([]);
    } finally {
      for (const { id, complexId } of before) await prisma.partner.update({ where: { id }, data: { complexId } });
    }
  });
});

describe("the owner's partners table", () => {
  it("counts the orders a partner completed, not a stored number", async () => {
    const admin = await prisma.user.findFirstOrThrow({ where: { role: "SUPER_ADMIN", deletedAt: null }, select: { id: true } });
    const token = await signAccessToken({ sub: admin.id, role: "SUPER_ADMIN", partnerId: null, doctorProfileId: null });
    const { GET } = await import("@/app/api/partners/route");
    const rows = (await (await GET(req("/api/partners?limit=100", token), {} as never)).json()).data as {
      id: string;
      completedOrders: number;
    }[];
    const real = await prisma.order.count({ where: { assignedLabId: lab.partnerId, status: "COMPLETED", deletedAt: null } });
    expect(rows.find((p) => p.id === lab.partnerId)?.completedOrders).toBe(real);
  });
});
