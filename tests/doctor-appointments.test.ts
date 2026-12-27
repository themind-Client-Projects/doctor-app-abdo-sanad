import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { baghdadDayKey } from "@/lib/time";
import { slotInstant } from "@/lib/doctor-slots";
import { bookableDoctor } from "./helpers-slot";

/**
 * What a doctor may record on their own book, and who is told.
 *
 * A visit two days ahead could be marked done (its patient told «اكتملت
 * زيارتك»), moved to yesterday, given the time «abc», and a refunded call
 * marked complete. A patient booked, moved or cancelled and the doctor whose
 * hour it was heard nothing.
 */

const DAY = 86_400_000;
let slot: Awaited<ReturnType<typeof bookableDoctor>>;
let doctorToken: string, patientId: string, patientToken: string;
const made: string[] = [];
const orders: string[] = [];

const req = (url: string, method: string, token: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function visit(at: Date, time: string, over: Record<string, unknown> = {}) {
  const a = await prisma.appointment.create({
    data: { doctorId: slot!.doctorId, patientId, date: slotInstant(at, time)!, time, ...over },
    select: { id: true },
  });
  made.push(a.id);
  return a.id;
}

async function patch(id: string, body: unknown, token = doctorToken) {
  const { PATCH } = await import("@/app/api/appointments/[id]/route");
  const res = await PATCH(req(`/api/appointments/${id}`, "PATCH", token, body), { params: Promise.resolve({ id }) } as never);
  return res.status;
}

const row = (id: string) => prisma.appointment.findUniqueOrThrow({ where: { id } });
const inbox = (userId: string, title: string, since: Date) =>
  prisma.notification.count({ where: { userId, title, createdAt: { gte: since } } });

beforeAll(async () => {
  slot = await bookableDoctor("IN_PERSON");
  if (!slot) return;
  doctorToken = await signAccessToken({
    sub: slot.userId, role: "DOCTOR", partnerId: slot.partnerId, doctorProfileId: slot.doctorId,
  });
  const p = await prisma.user.findFirstOrThrow({
    where: { role: "PATIENT", isActive: true, deletedAt: null, name: { not: null }, phone: { not: null } },
    select: { id: true },
  });
  patientId = p.id;
  patientToken = await signAccessToken({ sub: p.id, role: "PATIENT", partnerId: null, doctorProfileId: null });
});

// Only the rows made above, by id.
afterAll(async () => {
  await prisma.appointment.deleteMany({ where: { id: { in: made } } });
  await prisma.order.deleteMany({ where: { id: { in: orders } } });
});

describe("a doctor records only what has happened", () => {
  it("refuses an outcome before its day, the past, and a time that is no time", async () => {
    if (!slot) return console.warn("SKIP: no bookable doctor");
    const ahead = new Date(Date.now() + 40 * DAY);
    const id = await visit(ahead, "11:00");
    expect(await patch(id, { status: "completed" })).toBe(422);
    expect(await patch(id, { status: "no_show" })).toBe(422);
    expect(await patch(id, { date: baghdadDayKey(new Date(Date.now() - DAY)) })).toBe(422);
    expect(await patch(id, { time: "abc" })).toBe(400);
    expect(await row(id)).toMatchObject({ status: "scheduled", time: "11:00", date: slotInstant(ahead, "11:00") });
    // Moving it forward still works.
    expect(await patch(id, { time: "12:00" })).toBe(200);
    expect((await row(id)).time).toBe("12:00");
  });

  it("tells the patient the truth about a missed visit, and about its correction", async () => {
    if (!slot) return;
    const since = new Date();
    const id = await visit(new Date(Date.now() - DAY), "05:10");
    expect(await patch(id, { status: "no_show" })).toBe(200);
    expect(await inbox(patientId, "سُجّل عدم حضورك لموعدك", since)).toBe(1);
    expect(await patch(id, { status: "scheduled" })).toBe(200);
    // Nothing moved, so it does not say «تغيّر موعدك».
    expect(await inbox(patientId, "تغيّر موعدك", since)).toBe(0);
    expect(await inbox(patientId, "صُحّحت حالة موعدك — الموعد قائم", since)).toBe(1);
    expect(await patch(id, { status: "completed" })).toBe(200);
    // A visit that took place is corrected, never cancelled.
    expect(await patch(id, { status: "cancelled" })).toBe(422);
  });

  it("keeps a cancelled visit cancelled, its refunded order with it", async () => {
    if (!slot) return;
    const order = await prisma.order.create({
      data: { patientId, patientName: "x", patientPhone: "9647700000000", serviceType: "ONLINE_CONSULT", status: "CANCELLED" },
      select: { id: true },
    });
    orders.push(order.id);
    const id = await visit(new Date(Date.now() - DAY), "05:40", { status: "cancelled", type: "ONLINE", orderId: order.id });
    for (const status of ["completed", "no_show", "scheduled"]) expect(await patch(id, { status })).toBe(422);
    expect((await row(id)).status).toBe("cancelled");
    // The doctor's own note on it is still theirs to write.
    expect(await patch(id, { notes: "ملاحظة" })).toBe(200);
  });
});

describe("who may write a visit", () => {
  it("not a doctor: a visit would open the medical file of anyone they named", async () => {
    if (!slot) return;
    const stranger = await prisma.user.create({ data: { name: "غريب", role: "PATIENT" }, select: { id: true } });
    const { POST } = await import("@/app/api/appointments/route");
    const res = await POST(
      req("/api/appointments", "POST", doctorToken, {
        doctorId: slot.doctorId, patientId: stranger.id, type: "IN_PERSON", date: slot.date, time: slot.times[0],
      }),
      {} as never
    );
    const written = await prisma.appointment.count({ where: { patientId: stranger.id } });
    await prisma.user.delete({ where: { id: stranger.id } });
    expect(res.status).toBe(403);
    expect(written).toBe(0);
  });
});

describe("the doctor hears about their own book", () => {
  it("when a patient books and moves a visit, and not of their own changes", async () => {
    if (!slot) return;
    const since = new Date();
    const { POST } = await import("@/app/api/appointments/route");
    const res = await POST(
      req("/api/appointments", "POST", patientToken, {
        doctorId: slot.doctorId, type: "IN_PERSON", source: "DIRECT", date: slot.date, time: slot.times[0], acceptFee: true,
      }),
      {} as never
    );
    expect(res.status).toBe(201);
    const { data } = await res.json();
    made.push(data.id);
    expect(await inbox(slot.userId, "حجز موعد جديد لديك", since)).toBe(1);

    expect(await patch(data.id, { time: slot.times[1] }, patientToken)).toBe(200);
    expect(await inbox(slot.userId, "تغيّر وقت موعد لديك", since)).toBe(1);

    expect(await patch(data.id, { time: slot.times[2] })).toBe(200);
    expect(await inbox(slot.userId, "تغيّر وقت موعد لديك", since)).toBe(1);
    expect(await patch(data.id, { status: "cancelled" })).toBe(200);
    expect(await inbox(slot.userId, "أُلغي موعد لديك", since)).toBe(0);
    expect(await inbox(patientId, "أُلغي موعدك", since)).toBe(1);
  });
});
