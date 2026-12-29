import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { quoteService } from "@/server/services/pricing";

/**
 * Booking a doctor — owner's answers #42–#45, through the real handlers.
 *
 * Uses a real doctor with a working schedule. Their prices are restored, and
 * every appointment and request created here is removed.
 */

let doctor: {
  userId: string;
  profileId: string;
  partnerId: string;
  token: string;
  prices: { inPersonPrice: unknown; onlinePrice: unknown };
} | null = null;
let patient: { userId: string; token: string } | null = null;
let slot: { date: Date; time: string; later: string } | null = null;
const appointmentIds: string[] = [];
const orderIds: string[] = [];

function req(url: string, bearer: string | null, method = "GET", body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function book(body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/appointments/route");
  const res = await POST(req("/api/appointments", patient!.token, "POST", body), {} as never);
  const json = await res.json();
  if (json.data?.id) appointmentIds.push(json.data.id);
  return { status: res.status, data: json.data };
}

beforeAll(async () => {
  // A doctor who works some weekday, offers in-person consults, and is live.
  const d = await prisma.doctorProfile.findFirst({
    where: {
      schedules: { some: { isActive: true } },
      user: { isActive: true, deletedAt: null, partner: { status: "ACTIVE", deletedAt: null } },
    },
    select: {
      id: true,
      userId: true,
      inPersonPrice: true,
      onlinePrice: true,
      schedules: { where: { isActive: true }, take: 1, select: { dayOfWeek: true, startTime: true } },
      user: { select: { partner: { select: { id: true } } } },
    },
  });
  const p = await prisma.user.findFirst({ where: { role: "PATIENT", isActive: true, deletedAt: null, name: { not: null }, phone: { not: null } } });
  if (!d?.user.partner || !p) return;
  doctor = {
    userId: d.userId,
    profileId: d.id,
    partnerId: d.user.partner.id,
    token: await signAccessToken({ sub: d.userId, role: "DOCTOR", partnerId: d.user.partner.id, doctorProfileId: d.id }),
    prices: { inPersonPrice: d.inPersonPrice, onlinePrice: d.onlinePrice },
  };
  patient = { userId: p.id, token: await signAccessToken({ sub: p.id, role: "PATIENT", partnerId: null, doctorProfileId: null }) };

  // The next occurrence of that weekday, at least a week out, at start time —
  // as an instant in Baghdad (UTC+3).
  const { dayOfWeek, startTime } = d.schedules[0];
  const base = new Date(Date.now() + 8 * 86_400_000);
  while (new Date(base.getTime() + 3 * 3_600_000).getUTCDay() !== dayOfWeek) base.setTime(base.getTime() + 86_400_000);
  const [h, m] = startTime.split(":").map(Number);
  const local = new Date(base.getTime() + 3 * 3_600_000);
  const date = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), h - 3, m));
  const later = `${String(h + (m === 30 ? 1 : 0)).padStart(2, "0")}:${m === 30 ? "00" : "30"}`;
  slot = { date, time: startTime, later };
});

afterAll(async () => {
  await prisma.appointment.deleteMany({ where: { id: { in: appointmentIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  if (doctor) {
    await prisma.doctorProfile.update({
      where: { id: doctor.profileId },
      data: doctor.prices as never,
    });
  }
});

describe("the doctor's own price (#44)", () => {
  it("is set by the doctor, never below the contract minimum, and quoted everywhere", async () => {
    if (!doctor) return console.warn("SKIP: no scheduled doctor");
    const { PATCH } = await import("@/app/api/dashboard/doctor-prices/route");
    const { GET } = await import("@/app/api/dashboard/doctor-prices/route");
    const floor = (await (await GET(req("/api/dashboard/doctor-prices", doctor.token), {} as never)).json()).data.minimums
      .inPerson as number | null;
    if (floor) {
      const low = await PATCH(req("/api/dashboard/doctor-prices", doctor.token, "PATCH", { inPersonPrice: floor - 1 }), {} as never);
      expect(low.status).toBe(422);
    }
    const price = Math.max(floor ?? 0, 0) + 37_000;
    const res = await PATCH(req("/api/dashboard/doctor-prices", doctor.token, "PATCH", { inPersonPrice: price }), {} as never);
    expect(res.status).toBe(200);

    // The patient app shows it…
    const { GET: profile } = await import("@/app/api/public/doctors/[id]/route");
    const shown = await profile(req(`/api/public/doctors/${doctor.profileId}?service=IN_PERSON_CONSULT`, null), {
      params: Promise.resolve({ id: doctor.profileId }),
    } as never);
    expect(Number((await shown.json()).data.price)).toBe(price);
    // …and the order quote starts from it.
    const quote = await quoteService({ serviceType: "IN_PERSON_CONSULT", partnerId: doctor.partnerId });
    expect(Number(quote.subtotal)).toBe(price);
  });

  it("refuses a patient setting it", async () => {
    if (!patient) return console.warn("SKIP: no patient");
    const { PATCH } = await import("@/app/api/dashboard/doctor-prices/route");
    const res = await PATCH(req("/api/dashboard/doctor-prices", patient.token, "PATCH", { inPersonPrice: 1 }), {} as never);
    expect(res.status).toBe(403);
  });
});

describe("booking: the fee, the voucher serial, one patient per slot (#42, #43, #45)", () => {
  it("needs the fee accepted, writes the price, and numbers the booking", async () => {
    if (!doctor || !slot) return console.warn("SKIP: fixtures missing");
    const base = { doctorId: doctor.profileId, type: "IN_PERSON", date: slot.date.toISOString(), time: slot.time };
    const refused = await book(base);
    expect(refused.status).toBe(422);

    const ok = await book({ ...base, acceptFee: true });
    expect(ok.status).toBe(201);
    expect(ok.data.price).not.toBeNull();
    expect(ok.data.feeAcceptedAt).not.toBeNull();
    expect(typeof ok.data.seq).toBe("number");
  });

  it("refuses the same slot to a second booking, and a reschedule onto it", async () => {
    if (!doctor || !slot) return console.warn("SKIP: fixtures missing");
    const taken = await book({ doctorId: doctor.profileId, type: "IN_PERSON", date: slot.date.toISOString(), time: slot.time, acceptFee: true });
    expect(taken.status).toBe(409);

    const other = await book({ doctorId: doctor.profileId, type: "IN_PERSON", date: slot.date.toISOString(), time: slot.later, acceptFee: true });
    expect(other.status).toBe(201);
    const { PATCH } = await import("@/app/api/appointments/[id]/route");
    const moved = await PATCH(req(`/api/appointments/${other.data.id}`, patient!.token, "PATCH", { time: slot.time }), {
      params: Promise.resolve({ id: other.data.id }),
    } as never);
    expect(moved.status).toBe(409);
  });

  it("shows the slot as taken, and drops the doctor from a list asked for that time", async () => {
    if (!doctor || !slot) return console.warn("SKIP: fixtures missing");
    const { GET: profile } = await import("@/app/api/public/doctors/[id]/route");
    const body = (await (await profile(req(`/api/public/doctors/${doctor.profileId}`, null), {
      params: Promise.resolve({ id: doctor.profileId }),
    } as never)).json()).data;
    expect(body.booked.some((b: { time: string }) => b.time === slot!.time)).toBe(true);
    // Nothing about who booked it.
    expect(Object.keys(body.booked[0]).sort()).toEqual(["day", "time"]);

    const { GET: list } = await import("@/app/api/public/doctors/route");
    const at = slot.date.toISOString();
    const rows = (await (await list(req(`/api/public/doctors?at=${at}&limit=100`, null), {} as never)).json()).data as { id: string }[];
    expect(rows.some((r) => r.id === doctor!.profileId)).toBe(false);
  });
});

describe("a request to the call centre (#45, #47, #51)", () => {
  it("is a NEW order with no provider, carrying what the patient said", async () => {
    if (!patient) return console.warn("SKIP: no patient");
    const { POST } = await import("@/app/api/v1/me/requests/route");
    const gov = await prisma.governorate.findFirstOrThrow({ orderBy: { name: "asc" }, select: { id: true } });
    const res = await POST(
      req("/api/v1/me/requests", patient.token, "POST", {
        serviceType: "HOME_VISIT",
        governorateId: gov.id,
        area: "المنصور",
        address: "محلة 10 زقاق 5",
        intake: { healthStatus: "طريح الفراش", careNeeds: "تغيير ضماد يومي" },
      }),
      {} as never
    );
    expect(res.status).toBe(201);
    const { id } = (await res.json()).data;
    orderIds.push(id);
    const o = await prisma.order.findUniqueOrThrow({ where: { id }, include: { timeline: true } });
    expect(o.status).toBe("NEW");
    expect(o.assignedNurseId).toBeNull();
    expect((o.intake as { careNeeds: string }).careNeeds).toBe("تغيير ضماد يومي");
    expect(o.timeline[0].completedBy).toBe(patient.userId);
  });
});
