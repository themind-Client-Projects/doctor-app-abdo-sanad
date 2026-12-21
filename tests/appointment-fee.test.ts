import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { bookableDoctor } from "./helpers-slot";

/**
 * #43 — the fee the drawer shows is the fee the booking records. The drawer
 * showed the listing's price while the booking quoted with discounts and, with
 * no storefront, always at the DIRECT price.
 */

let token: string | null = null;
let doctorId: string | null = null;
let slot: Awaited<ReturnType<typeof bookableDoctor>> = null;
const made: string[] = [];

const req = (url: string, method = "GET", body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

beforeAll(async () => {
  const p = await prisma.user.findFirst({ where: { role: "PATIENT", isActive: true, deletedAt: null, name: { not: null } } });
  const d = await bookableDoctor("IN_PERSON", "SANAD");
  if (!p || !d) return;
  token = await signAccessToken({ sub: p.id, role: "PATIENT", partnerId: null, doctorProfileId: null });
  doctorId = d.doctorId;
  slot = d;
});

afterAll(async () => {
  if (made.length) await prisma.appointment.deleteMany({ where: { id: { in: made } } });
});

describe("the appointment fee", () => {
  it("is quoted, accepted and recorded as one figure; a stale one is refused", async () => {
    if (!token || !doctorId || !slot) return console.warn("SKIP: fixtures missing");
    const { GET } = await import("@/app/api/v1/me/quote/route");
    const quote = (await (await GET(req(`/api/v1/me/quote?doctorId=${doctorId}&type=IN_PERSON&source=SANAD`), {} as never)).json())
      .data.price as number | null;
    if (quote === null) return console.warn("SKIP: no consultation price configured");

    const { POST } = await import("@/app/api/appointments/route");
    const { date, times } = slot;
    const book = (time: string, acceptedPrice: number) =>
      POST(
        req("/api/appointments", "POST", {
          doctorId,
          type: "IN_PERSON",
          date,
          time,
          acceptFee: true,
          source: "SANAD",
          acceptedPrice,
        }),
        {} as never
      );

    const stale = await book(times[0], quote + 1);
    expect(stale.status).toBe(409);

    const res = await book(times[1], quote);
    expect(res.status).toBe(201);
    const { id, price } = (await res.json()).data;
    made.push(id);
    expect(Number(price)).toBe(quote);
  });
});
