import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { creditWallet } from "@/server/services/patient-wallet";
import { bookableDoctor } from "./helpers-slot";

/**
 * What the audit of 2026-12-21 found on the patient's side, held in place
 * through the real handlers: an online call holds the doctor's time, a card is
 * one booking, a cancel gives everything back, and the patient is told.
 *
 * On its own throwaway patient, removed at the end with all it made.
 */

let patientId = "";
let token = "";
let doctorToken = "";
let slot: Awaited<ReturnType<typeof bookableDoctor>> = null;
let deduction = false;

const req = (url: string, method = "GET", body?: unknown, bearer = token) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const at = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const none = { params: Promise.resolve({}) } as never;

async function feed() {
  const { GET } = await import("@/app/api/v1/me/bookings/route");
  return (await (await GET(req("/api/v1/me/bookings"), none)).json()).data as {
    upcoming: Record<string, unknown>[];
    past: Record<string, unknown>[];
  };
}
const inbox = () => prisma.notification.findMany({ where: { userId: patientId }, orderBy: { createdAt: "asc" } });
const balance = async () => Number((await prisma.patientWallet.findUnique({ where: { userId: patientId } }))?.balance ?? 0);

beforeAll(async () => {
  const stamp = String(Date.now()).slice(-8);
  const user = await prisma.user.create({
    data: { name: "مريض فحص التطبيق", phone: `96479${stamp}`, role: "PATIENT", isActive: true },
    select: { id: true },
  });
  patientId = user.id;
  token = await signAccessToken({ sub: user.id, role: "PATIENT", partnerId: null, doctorProfileId: null });
  slot = await bookableDoctor("ONLINE");
  if (slot) {
    doctorToken = await signAccessToken({
      sub: slot.userId, role: "DOCTOR", partnerId: slot.partnerId, doctorProfileId: slot.doctorId,
    });
  }
  deduction = (await prisma.featureFlag.findUnique({ where: { key: "booking.electronic_deduction" } }))?.isEnabled ?? false;
  await creditWallet({ userId: patientId, amount: 500_000, reason: "TOPUP", description: "فحص" });
});

afterAll(async () => {
  const orders = await prisma.order.findMany({ where: { patientId }, select: { id: true } });
  await prisma.appointment.deleteMany({ where: { patientId } });
  await prisma.labSample.deleteMany({ where: { orderId: { in: orders.map((o) => o.id) } } });
  await prisma.activityLog.deleteMany({ where: { OR: [{ userId: patientId }, { entityId: { in: orders.map((o) => o.id) } }] } });
  await prisma.patientTransaction.deleteMany({ where: { wallet: { userId: patientId } } });
  await prisma.patientWallet.deleteMany({ where: { userId: patientId } });
  await prisma.order.deleteMany({ where: { patientId } });
  await prisma.membership.deleteMany({ where: { userId: patientId } });
  await prisma.user.delete({ where: { id: patientId } });
});

const bookCall = async (time: string) => {
  const { POST } = await import("@/app/api/v1/me/bookings/route");
  const res = await POST(
    req("/api/v1/me/bookings", "POST", {
      serviceType: "ONLINE_CONSULT",
      providerId: slot!.partnerId,
      source: "DIRECT",
      payFromWallet: true,
      slot: { date: slot!.date, time },
    }),
    none
  );
  return { status: res.status, data: (await res.json()).data };
};

describe("a top-up", () => {
  it("is told to the patient", async () => {
    expect((await inbox()).some((n) => n.type === "wallet")).toBe(true);
  });
});

describe("an online consultation", () => {
  let first: { id: string; appointmentId: string; totalAmount: number };
  let before = 0;

  it("holds the doctor's time, so a second booking of it is refused", async () => {
    if (!slot) return console.warn("SKIP: no online doctor with hours");
    before = await balance();
    const a = await bookCall(slot.times[0]);
    expect(a.status, JSON.stringify(a.data)).toBe(201);
    first = a.data;
    const held = await prisma.appointment.findUniqueOrThrow({ where: { id: first.appointmentId } });
    expect(held).toMatchObject({ orderId: first.id, time: slot.times[0], type: "ONLINE", status: "scheduled" });
    expect((await bookCall(slot.times[0])).status).toBe(409);

    // And it is off the doctor's own list of free times.
    const { GET } = await import("@/app/api/public/doctors/[id]/route");
    const doc = (await (await GET(req(`/api/public/doctors/${slot.doctorId}`), at(slot.doctorId))).json()).data;
    expect(doc.booked).toContainEqual({ day: slot.day, time: slot.times[0] });
  });

  it("is one card, on the day it is for, first in «القادمة»", async () => {
    if (!slot) return;
    const { upcoming, past } = await feed();
    const cards = [...upcoming, ...past].filter((c) => c.id === first.appointmentId || c.id === first.id);
    expect(cards).toHaveLength(1);
    expect(upcoming[0]).toMatchObject({
      id: first.appointmentId, orderId: first.id, time: slot.times[0], canCancel: true, canReschedule: true,
      price: Number(first.totalAmount),
    });
    expect(String(upcoming[0].rebookHref)).toContain(slot.doctorId);
  });

  it("moves with a reschedule, in the note dispatch reads as well", async () => {
    if (!slot) return;
    const { PATCH } = await import("@/app/api/appointments/[id]/route");
    const res = await PATCH(
      req(`/api/appointments/${first.appointmentId}`, "PATCH", { date: slot.date, time: slot.times[1] }),
      at(first.appointmentId)
    );
    expect(res.status).toBe(200);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: first.id }, select: { notes: true } });
    expect(order.notes).toContain(`${slot.day} ${slot.times[1]}`);
  });

  it("gives the time and the money back when the patient cancels", async () => {
    if (!slot) return;
    const { POST } = await import("@/app/api/v1/me/bookings/[id]/cancel/route");
    const res = await POST(req(`/api/v1/me/bookings/${first.appointmentId}/cancel`, "POST"), at(first.appointmentId));
    expect(res.status).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: first.id } })).status).toBe("CANCELLED");
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: first.appointmentId } })).status).toBe("cancelled");
    expect(await balance()).toBe(before);
    expect((await inbox()).some((n) => n.type === "order_update" && n.title.includes("أُلغي"))).toBe(true);
  });

  it("does the same when the DOCTOR cancels", async () => {
    if (!slot) return;
    const b = await bookCall(slot.times[1]);
    expect(b.status).toBe(201);
    if (deduction) expect(await balance()).toBe(before - Number(b.data.totalAmount));
    const { PATCH } = await import("@/app/api/appointments/[id]/route");
    const res = await PATCH(
      req(`/api/appointments/${b.data.appointmentId}`, "PATCH", { status: "cancelled" }, doctorToken),
      at(b.data.appointmentId)
    );
    expect(res.status).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: b.data.id } })).status).toBe("CANCELLED");
    expect(await balance()).toBe(before);
  });
});

describe("what a patient may do to an appointment", () => {
  it("is not: book outside the doctor's hours, in the past, or mark a visit done", async () => {
    if (!slot) return;
    const { POST } = await import("@/app/api/appointments/route");
    const book = (over: Record<string, unknown>) =>
      POST(
        req("/api/appointments", "POST", {
          doctorId: slot!.doctorId, type: "ONLINE", source: "DIRECT", date: slot!.date, time: slot!.times[0], acceptFee: true, ...over,
        }),
        none
      );
    expect((await book({ time: "03:00" })).status).toBe(422);
    expect((await book({ date: "2026-01-06T12:00:00+03:00" })).status).toBe(422);
    // A status sent along is not taken.
    const made = await book({ status: "completed" });
    expect(made.status).toBe(201);
    const { id, status } = (await made.json()).data;
    expect(status).toBe("scheduled");

    const route = await import("@/app/api/appointments/[id]/route");
    const { PATCH } = route;
    expect((await PATCH(req(`/api/appointments/${id}`, "PATCH", { status: "completed" }), at(id))).status).toBe(403);
    // Cancelled, never deleted: a deleted visit told nobody and left its order open.
    expect(route).not.toHaveProperty("DELETE");
    expect(await import("@/app/api/orders/[id]/route")).not.toHaveProperty("DELETE");
  });
});

describe("a membership use", () => {
  it("is spent by a booking and returned by its cancellation", async () => {
    if (!slot) return;
    const plan = await prisma.healthPlan.findFirst({ select: { id: true } });
    if (!plan) return console.warn("SKIP: no plan");
    const m = await prisma.membership.create({
      data: {
        userId: patientId, planId: plan.id, planName: "فحص", pricePaid: 0, discountPercent: 0,
        expiresAt: new Date(Date.now() + 30 * 86_400_000), status: "ACTIVE",
        entitlements: { create: { serviceType: "ONLINE_CONSULT", label: "فحص", quota: 2, state: "AVAILABLE", sortOrder: 1 } },
      },
      include: { entitlements: true },
    });
    const used = async () => (await prisma.membershipEntitlement.findUniqueOrThrow({ where: { id: m.entitlements[0].id } })).used;
    const b = await bookCall(slot.times[2]);
    expect(b.status).toBe(201);
    expect(await used()).toBe(1);
    const { POST } = await import("@/app/api/v1/me/bookings/[id]/cancel/route");
    await POST(req("/x", "POST"), at(b.data.appointmentId));
    expect(await used()).toBe(0);
    await POST(req("/x", "POST"), at(b.data.appointmentId));
    expect(await used()).toBe(0);
  });
});

describe("a lab result", () => {
  it("opens for the patient only once the lab sends it, and is announced", async () => {
    const lab = await prisma.partner.findFirst({ where: { type: "LAB", deletedAt: null }, select: { id: true, userId: true } });
    if (!lab) return console.warn("SKIP: no lab");
    const order = await prisma.order.create({
      data: {
        patientId, patientName: "فحص", patientPhone: "9647900000000", serviceType: "LAB_TEST", status: "ASSIGNED", assignedLabId: lab.id,
      },
    });
    const sample = await prisma.labSample.create({
      data: { orderId: order.id, labId: lab.id, sampleType: "CBC", status: "testing", results: { HGB: "13.5" } },
    });
    const labToken = await signAccessToken({ sub: lab.userId, role: "LAB", partnerId: lab.id, doctorProfileId: null });
    const { GET } = await import("@/app/api/v1/me/results/route");
    const mine = async () => ((await (await GET(req("/x"), none)).json()).data as { id: string; results: unknown }[]).find((r) => r.id === sample.id);
    const { PATCH } = await import("@/app/api/lab-samples/[id]/route");

    await PATCH(req("/x", "PATCH", { status: "ready" }, labToken), at(sample.id));
    expect((await mine())?.results).toBeNull();
    await PATCH(req("/x", "PATCH", { status: "sent_to_patient" }, labToken), at(sample.id));
    expect((await mine())?.results).toEqual({ HGB: "13.5" });
    expect((await inbox()).filter((n) => n.type === "result_ready")).toHaveLength(2);
  });
});

describe("another person's order", () => {
  it("cannot be followed by a provider with nothing to do with it", async () => {
    if (!slot) return;
    const order = await prisma.order.findFirstOrThrow({ where: { patientId } });
    const { GET } = await import("@/app/api/v1/me/orders/[id]/timeline/route");
    expect((await GET(req("/x"), at(order.id))).status).toBe(200);
    expect((await GET(req("/x", "GET", undefined, doctorToken), at(order.id))).status).toBe(403);
  });
});
