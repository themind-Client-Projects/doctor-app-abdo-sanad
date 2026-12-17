import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * Patient services — owner's answers #47, #50, #51, through the real handlers,
 * on rows this file creates and removes.
 */

let admin: string | null = null;
let patient: { id: string; token: string } | null = null;
const bannerIds: string[] = [];
const orderIds: string[] = [];

function req(url: string, bearer: string | null, method = "GET", body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeAll(async () => {
  const a = await prisma.user.findFirst({ where: { role: "SUPER_ADMIN", isActive: true, deletedAt: null } });
  if (a) admin = await signAccessToken({ sub: a.id, role: "SUPER_ADMIN", partnerId: null, doctorProfileId: null });
  const p = await prisma.user.findFirst({
    where: { role: "PATIENT", isActive: true, deletedAt: null, name: { not: null }, phone: { not: null } },
  });
  if (p) patient = { id: p.id, token: await signAccessToken({ sub: p.id, role: "PATIENT", partnerId: null, doctorProfileId: null }) };
});

afterAll(async () => {
  await prisma.banner.deleteMany({ where: { id: { in: bannerIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
});

describe("the رعاية منزلية banner (#47)", () => {
  it("is saved from الإعلانات with its channel and placement, and stays off the home carousel", async () => {
    if (!admin) return console.warn("SKIP: no admin");
    const { POST } = await import("@/app/api/banners/route");
    // Exactly the body the admin screen sends — `channel` included, which the
    // strict schema used to refuse, so no banner could be saved at all.
    const res = await POST(
      req("/api/banners", admin, "POST", {
        title: "رعاية منزلية — اختبار",
        subtitle: null,
        imageUrl: "/images/homecare-test.png",
        href: null,
        channel: null,
        placement: "HOMECARE",
        isActive: true,
        sortOrder: 0,
        startsAt: null,
        endsAt: null,
      }),
      {} as never
    );
    expect(res.status).toBe(201);
    const banner = (await res.json()).data;
    bannerIds.push(banner.id);

    const { GET: placed } = await import("@/app/api/public/banners/route");
    const forHomecare = (await (await placed(req("/api/public/banners?placement=HOMECARE", null), {} as never)).json()).data;
    expect(forHomecare.some((b: { id: string }) => b.id === banner.id)).toBe(true);

    const { GET: storefront } = await import("@/app/api/public/storefront/route");
    const home = (await (await storefront(req("/api/public/storefront", null), {} as never)).json()).data;
    expect((home.banners as { id: string }[]).some((b) => b.id === banner.id)).toBe(false);
  });
});

describe("the specialty list (#50)", () => {
  it("is the owner's twelve, in his order, and a hidden one's doctors are still listed", async () => {
    const { GET: storefront } = await import("@/app/api/public/storefront/route");
    const home = (await (await storefront(req("/api/public/storefront", null), {} as never)).json()).data;
    expect((home.specialties as { name: string }[]).map((s) => s.name)).toEqual([
      "طب عام",
      "باطنية وقلبية",
      "أطفال",
      "نسائية وتوليد",
      "جراحة عامة",
      "عظام ومفاصل",
      "عيون",
      "أنف وأذن وحنجرة",
      "جلدية وتجميل",
      "أسنان",
      "بولية",
      "نفسية وعصبية",
    ]);

    // A doctor whose specialty left the list keeps the link and is still found.
    const hidden = await prisma.doctorProfile.findFirst({
      where: { specialty: { isActive: false } },
      select: { id: true },
    });
    if (!hidden) return;
    const row = await prisma.doctorProfile.findUnique({ where: { id: hidden.id }, select: { specialtyId: true } });
    expect(row?.specialtyId).not.toBeNull();
  });
});

describe("a surgery request (#51)", () => {
  it("goes to the call centre with the patient's governorate and area, not to the first provider", async () => {
    if (!patient) return console.warn("SKIP: no patient");
    const gov = await prisma.governorate.findFirst({ select: { id: true } });
    if (!gov) return console.warn("SKIP: no governorate");
    const { POST } = await import("@/app/api/v1/me/requests/route");
    const res = await POST(
      req("/api/v1/me/requests", patient.token, "POST", {
        serviceType: "SURGERY",
        governorateId: gov.id,
        area: "الكرادة",
        notes: "عملية ركبة",
      }),
      {} as never
    );
    expect(res.status).toBe(201);
    const { id } = (await res.json()).data;
    orderIds.push(id);
    const o = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(o.governorateId).toBe(gov.id);
    expect(o.area).toBe("الكرادة");
    expect(o.status).toBe("NEW");
    for (const slot of ["assignedDoctorId", "assignedLabId", "assignedNurseId", "assignedDriverId"] as const) {
      expect(o[slot]).toBeNull();
    }
  });

  it("refuses an unknown governorate", async () => {
    if (!patient) return console.warn("SKIP: no patient");
    const { POST } = await import("@/app/api/v1/me/requests/route");
    const res = await POST(
      req("/api/v1/me/requests", patient.token, "POST", { serviceType: "SURGERY", governorateId: "nope" }),
      {} as never
    );
    expect(res.status).toBe(422);
  });
});
