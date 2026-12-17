import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/** المفضلات — the profile row that read «قريباً», through the real handlers. */

let patient: { id: string; token: string } | null = null;
let otherPatient: string | null = null;
let doctorUser: string | null = null;
let partnerId: string | null = null;

function req(url: string, bearer: string, method = "GET", body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function list(token: string) {
  const { GET } = await import("@/app/api/v1/me/favorites/route");
  return (await (await GET(req("/api/v1/me/favorites", token), {} as never)).json()).data as { partnerId: string; doctorProfileId: string | null }[];
}

beforeAll(async () => {
  const [p1, p2] = await prisma.user.findMany({
    where: { role: "PATIENT", isActive: true, deletedAt: null },
    take: 2,
    orderBy: { createdAt: "asc" },
  });
  const doc = await prisma.partner.findFirst({
    where: { type: "DOCTOR", status: "ACTIVE", deletedAt: null, user: { doctorProfile: { isNot: null } } },
  });
  if (p1) patient = { id: p1.id, token: await signAccessToken({ sub: p1.id, role: "PATIENT", partnerId: null, doctorProfileId: null }) };
  if (p2) otherPatient = await signAccessToken({ sub: p2.id, role: "PATIENT", partnerId: null, doctorProfileId: null });
  if (doc) {
    partnerId = doc.id;
    doctorUser = await signAccessToken({ sub: doc.userId, role: "DOCTOR", partnerId: doc.id, doctorProfileId: null });
  }
  if (patient && partnerId) await prisma.favorite.deleteMany({ where: { userId: patient.id, partnerId } });
});

afterAll(async () => {
  if (patient && partnerId) await prisma.favorite.deleteMany({ where: { userId: patient.id, partnerId } });
});

describe("المفضلات", () => {
  it("saves a doctor once, lists it with a way back to their page, and unsaves it", async () => {
    if (!patient || !partnerId) return console.warn("SKIP: fixtures missing");
    const { POST } = await import("@/app/api/v1/me/favorites/route");
    expect((await POST(req("/api/v1/me/favorites", patient.token, "POST", { partnerId }), {} as never)).status).toBe(201);
    // Saving again is not an error, and does not save twice.
    expect((await POST(req("/api/v1/me/favorites", patient.token, "POST", { partnerId }), {} as never)).status).toBe(201);
    const mine = (await list(patient.token)).filter((f) => f.partnerId === partnerId);
    expect(mine).toHaveLength(1);
    expect(mine[0].doctorProfileId).toBeTruthy();

    // It is mine alone.
    if (otherPatient) expect((await list(otherPatient)).some((f) => f.partnerId === partnerId)).toBe(false);

    const { DELETE } = await import("@/app/api/v1/me/favorites/[partnerId]/route");
    await DELETE(req(`/api/v1/me/favorites/${partnerId}`, patient.token, "DELETE"), {
      params: Promise.resolve({ partnerId }),
    } as never);
    expect((await list(patient.token)).some((f) => f.partnerId === partnerId)).toBe(false);
  });

  it("refuses an unknown provider, and any caller who is not a patient", async () => {
    if (!patient || !doctorUser) return console.warn("SKIP: fixtures missing");
    const { POST } = await import("@/app/api/v1/me/favorites/route");
    expect((await POST(req("/api/v1/me/favorites", patient.token, "POST", { partnerId: "no-such-partner" }), {} as never)).status).toBe(404);
    expect((await POST(req("/api/v1/me/favorites", doctorUser, "POST", { partnerId: partnerId! }), {} as never)).status).toBe(403);
  });
});
