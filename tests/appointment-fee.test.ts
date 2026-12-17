import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * #43 — the fee the drawer shows is the fee the booking records. The drawer
 * showed the listing's price while the booking quoted with discounts and, with
 * no storefront, always at the DIRECT price.
 */

let token: string | null = null;
let doctorId: string | null = null;
const made: string[] = [];

const req = (url: string, method = "GET", body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

beforeAll(async () => {
  const p = await prisma.user.findFirst({ where: { role: "PATIENT", isActive: true, deletedAt: null, name: { not: null } } });
  const d = await prisma.doctorProfile.findFirst({
    where: { user: { partner: { status: "ACTIVE", deletedAt: null } } },
    select: { id: true },
  });
  if (!p || !d) return;
  token = await signAccessToken({ sub: p.id, role: "PATIENT", partnerId: null, doctorProfileId: null });
  doctorId = d.id;
});

afterAll(async () => {
  if (made.length) await prisma.appointment.deleteMany({ where: { id: { in: made } } });
});

describe("the appointment fee", () => {
  it("is quoted, accepted and recorded as one figure; a stale one is refused", async () => {
    if (!token || !doctorId) return console.warn("SKIP: fixtures missing");
    const { GET } = await import("@/app/api/v1/me/quote/route");
    const quote = (await (await GET(req(`/api/v1/me/quote?doctorId=${doctorId}&type=IN_PERSON&source=SANAD`), {} as never)).json())
      .data.price as number | null;
    if (quote === null) return console.warn("SKIP: no consultation price configured");

    const { POST } = await import("@/app/api/appointments/route");
    const date = new Date(Date.now() + 40 * 86_400_000);
    const book = (time: string, acceptedPrice: number) =>
      POST(
        req("/api/appointments", "POST", {
          doctorId,
          type: "IN_PERSON",
          date: date.toISOString(),
          time,
          acceptFee: true,
          source: "SANAD",
          acceptedPrice,
        }),
        {} as never
      );

    const stale = await book("07:15", quote + 1);
    expect(stale.status).toBe(409);

    const res = await book("07:30", quote);
    expect(res.status).toBe(201);
    const { id, price } = (await res.json()).data;
    made.push(id);
    expect(Number(price)).toBe(quote);
  });
});
